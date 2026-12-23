import { describe, expect, it } from 'vitest'

import {
  NEW_TASK_DEFAULTS,
  defaultStrictDeadline,
  initialWaitsForDue,
  taskInputSchema,
  withNewTaskDefaults,
} from '../task-input'

const UUID = '00000000-0000-0000-0000-000000000000'

const base = {
  title: 'A task',
  emoji: '📝',
  due: '2026-5-1',
  dueTime: null,
  strictDeadline: false,
  repeat: 'No Repeat' as const,
  repeatInterval: 1,
  repeatUnit: 'day' as const,
  repeatWeekdays: [false, false, false, false, false, false, false],
  timeFrame: 30,
  timekeeperId: null,
  timeframeType: 'fixed' as const,
  subtasks: [],
}

describe('taskInputSchema', () => {
  it('accepts a valid fixed-time-frame task', () => {
    expect(taskInputSchema.safeParse(base).success).toBe(true)
  })

  describe('tags', () => {
    it('defaults to an empty array when omitted', () => {
      const r = taskInputSchema.safeParse(base)
      expect(r.success && r.data.tags).toEqual([])
    })

    it('trims, drops blanks, and dedupes case-insensitively', () => {
      const r = taskInputSchema.safeParse({
        ...base,
        tags: ['  work ', 'Work', '', 'home', 'home'],
      })
      expect(r.success && r.data.tags).toEqual(['work', 'home'])
    })

    it('rejects too many tags', () => {
      expect(
        taskInputSchema.safeParse({
          ...base,
          tags: Array.from({ length: 21 }, (_, i) => `t${i}`),
        }).success,
      ).toBe(false)
    })
  })

  it('requires a non-empty title and a sane emoji', () => {
    expect(taskInputSchema.safeParse({ ...base, title: '' }).success).toBe(
      false,
    )
    expect(
      taskInputSchema.safeParse({ ...base, emoji: 'x'.repeat(17) }).success,
    ).toBe(false)
  })

  it('requires a positive integer repeatInterval', () => {
    expect(
      taskInputSchema.safeParse({ ...base, repeatInterval: 0 }).success,
    ).toBe(false)
    expect(
      taskInputSchema.safeParse({ ...base, repeatInterval: 1.5 }).success,
    ).toBe(false)
  })

  describe('timeFrame / timekeeper XOR', () => {
    it('rejects no time frame and no timekeeper', () => {
      expect(
        taskInputSchema.safeParse({
          ...base,
          timeFrame: 0,
          timekeeperId: null,
        }).success,
      ).toBe(false)
    })

    it('accepts no time frame tracked under a timekeeper', () => {
      expect(
        taskInputSchema.safeParse({
          ...base,
          timeFrame: 0,
          timekeeperId: UUID,
        }).success,
      ).toBe(true)
    })

    it('rejects a positive time frame that also names a timekeeper', () => {
      expect(
        taskInputSchema.safeParse({
          ...base,
          timeFrame: 30,
          timekeeperId: UUID,
        }).success,
      ).toBe(false)
    })
  })
})

describe('new-task defaults', () => {
  it('are strict (one-offs only), wait until due and 15 min, with canDoEarly in sync', () => {
    expect(NEW_TASK_DEFAULTS).toEqual({
      strictDeadline: true,
      strictDeadlineWhenRepeating: false,
      surface: 'due',
      canDoEarly: false,
      timeFrame: 15,
      repeatExceptions: [],
      repeatUntil: null,
    })
    expect(NEW_TASK_DEFAULTS.canDoEarly).toBe(
      NEW_TASK_DEFAULTS.surface !== 'due',
    )
  })

  it('defaultStrictDeadline is on for one-offs and off for repeats', () => {
    expect(defaultStrictDeadline(undefined)).toBe(true)
    expect(defaultStrictDeadline('No Repeat')).toBe(true)
    expect(defaultStrictDeadline('Daily')).toBe(false)
    expect(defaultStrictDeadline('Custom')).toBe(false)
  })

  it('withNewTaskDefaults leaves a repeating task non-strict', () => {
    const { strictDeadline: _s, ...noStrict } = base
    expect(
      withNewTaskDefaults({ ...noStrict, repeat: 'Weekly' }),
    ).toMatchObject({ strictDeadline: false })
  })

  it('withNewTaskDefaults gives a 15 min time frame, but not to a Child', () => {
    const { timeFrame: _t, ...noTime } = base
    expect(withNewTaskDefaults(noTime)).toMatchObject({ timeFrame: 15 })
    const child = withNewTaskDefaults({ ...noTime, timekeeperId: UUID })
    expect((child as { timeFrame?: number }).timeFrame).toBeUndefined()
  })

  it('withNewTaskDefaults fills only the fields left out', () => {
    const { strictDeadline: _s, ...noStrict } = base
    const r = taskInputSchema.safeParse(withNewTaskDefaults(noStrict))
    expect(r.success && r.data).toMatchObject({
      strictDeadline: true,
      surface: 'due',
      canDoEarly: false,
    })
  })

  it('withNewTaskDefaults keeps explicit values', () => {
    expect(
      withNewTaskDefaults({
        ...base,
        strictDeadline: false,
        surface: 'counting',
      }),
    ).toMatchObject({ strictDeadline: false, surface: 'counting' })
  })

  it('withNewTaskDefaults honours a legacy client that sent only canDoEarly', () => {
    const out = withNewTaskDefaults({ ...base, canDoEarly: true })
    expect(out).toMatchObject({ canDoEarly: true })
    expect((out as { surface?: string }).surface).toBeUndefined()
  })

  it('withNewTaskDefaults passes non-objects through for the schema to reject', () => {
    expect(withNewTaskDefaults(null)).toBeNull()
    expect(withNewTaskDefaults([1])).toEqual([1])
  })

  it('initialWaitsForDue uses the default only when nothing is stored', () => {
    expect(initialWaitsForDue(undefined, undefined)).toBe(true)
    expect(initialWaitsForDue('counting', true)).toBe(false)
    expect(initialWaitsForDue('anytime', true)).toBe(false)
    expect(initialWaitsForDue('due', false)).toBe(true)
    expect(initialWaitsForDue(undefined, false)).toBe(true)
    expect(initialWaitsForDue(undefined, true)).toBe(false)
  })
})
