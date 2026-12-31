import { newSafeDate } from '@dtn/shared/helpers'
import {
  
  availableFor,
  settingsInputSchema,
  withAvailable
} from '@dtn/shared/settings'
import { describe, expect, it } from 'vitest'

import { computeDayTarget, computeProgress } from '../progress-math'
import type {UserSettings} from '@dtn/shared/settings';
import type {Task} from '@dtn/shared/schema';

const makeTask = (over: Partial<Task> = {}): Task => ({
  id: 'task-test',
  userId: 'user-test',
  title: 'A task',
  emoji: '📝',
  due: '2026-5-1',
  dueTime: null,
  strictDeadline: false,
  canDoEarly: true,
  repeat: 'No Repeat',
  repeatInterval: 1,
  repeatUnit: 'day',
  repeatWeekdays: [false, false, false, false, false, false, false],
  timeFrame: 60,
  timekeeperId: null,
  timeframeType: 'fluid',
  timerStartedAt: null,
  timerAccumulatedSeconds: 0,
  measurementCount: 0,
  snooze: null,
  subtasks: [],
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...over,
})

// 2026-5-1 is a Friday (getDay() = 5); May stays clear of DST.
const friday = newSafeDate('2026-5-1')
const saturday = newSafeDate('2026-5-2')

// Awake 07:00–22:00: a 15h (900-min) waking day.
const base: UserSettings = {
  workdayStartMin: 7 * 60,
  workdayEndMin: 22 * 60,
  horizonDays: 14,
  availableMinByWeekday: null,
}
const week = (weekday: number, weekend: number) => [
  weekend,
  weekday,
  weekday,
  weekday,
  weekday,
  weekday,
  weekend,
]
const target = (day: Date, tasks: Array<Task>, s: UserSettings, done = 0) =>
  computeDayTarget(day, tasks, done, s).cappedTodo

describe('Daily Target split by Time Available', () => {
  const backlog = [makeTask({ timeFrame: 1400 })]

  it('unset rows give exactly the even split', () => {
    expect(target(friday, backlog, base)).toBe(100) // ceil(1400 / 14)
    expect(
      target(friday, backlog, {
        ...base,
        availableMinByWeekday: Array(7).fill(900),
      }),
    ).toBe(100)
  })

  it('a short day among long ones asks for much less than its time', () => {
    // Friday 3h, every other day 15h.
    const rows = Array(7).fill(900)
    rows[5] = 180
    // Two Fridays in the window: 1400 × 180 / (2 × 180 + 12 × 900) = 22.6
    expect(
      target(friday, backlog, { ...base, availableMinByWeekday: rows }),
    ).toBe(23)
  })

  it('a long day asks for more than the even share', () => {
    // Weekdays 5h, weekends 15h: Saturday gets 1400 × 900 / (2 × (5 × 300 + 2 × 900))
    const s = { ...base, availableMinByWeekday: week(300, 900) }
    expect(target(saturday, backlog, s)).toBe(191)
    expect(target(friday, backlog, s)).toBe(64) // 1400 × 300 / 6600
  })

  it('a day with no time asks for nothing, and the day is won', () => {
    const rows = Array(7).fill(900)
    rows[5] = 0
    const s = { ...base, availableMinByWeekday: rows }
    expect(target(friday, backlog, s)).toBe(0)
    const { result } = computeProgress(friday, {
      completedTodayMin: 0,
      streakBeforeToday: 3,
      lives: 0,
      bestStreakBefore: 3,
      allTasks: backlog,
      settings: s,
    })
    expect(result.todo).toBe(0)
    expect(result.streak).toBe(4)
  })

  it('caps at the day’s own time, with the recurring floor scaled down', () => {
    // A daily 400-min task (steady 400/day) and a huge backlog. Friday has 5h,
    // every other day 15h. Unscaled, the floor (400 + 60) would lift the cap
    // to 460 on a 300-min day; scaled it is 400 × 14 × 300 / 12000 + 60 = 200,
    // so the cap is the day's own 300.
    const rows = Array(7).fill(900)
    rows[5] = 300
    const tasks = [
      makeTask({ id: 'a', timeFrame: 20000 }),
      makeTask({ id: 'b', repeat: 'Daily', timeFrame: 400 }),
    ]
    // Two Fridays in the window: sum = 2 × 300 + 12 × 900 = 11400
    expect(
      target(friday, tasks, { ...base, availableMinByWeekday: rows }),
    ).toBe(300)
  })

  it('tells the Morning Brief tomorrow’s target', () => {
    const s = { ...base, availableMinByWeekday: week(300, 900) }
    const { result } = computeProgress(friday, {
      completedTodayMin: 0,
      streakBeforeToday: 0,
      lives: 0,
      bestStreakBefore: 0,
      allTasks: backlog,
      settings: s,
    })
    expect(result.todo).toBe(64)
    expect(result.tomorrowTodo).toBe(191)
  })
})

describe('Time Available settings', () => {
  it('clamps a row to the waking day', () => {
    const s = { ...base, availableMinByWeekday: week(1200, 1200) }
    expect(availableFor(s, friday)).toBe(900)
  })

  it('stores null once every day is its whole waking day again', () => {
    const s = { ...base, availableMinByWeekday: week(900, 900) }
    s.availableMinByWeekday[5] = 300
    expect(withAvailable(s, 5, 900)).toBeNull()
    expect(withAvailable(base, 1, 300)).toEqual([
      900, 300, 900, 900, 900, 900, 900,
    ])
  })

  it('rejects a week with no time at all, and accepts older clients without the field', () => {
    const { availableMinByWeekday: _, ...old } = base
    expect(settingsInputSchema.safeParse(old).success).toBe(true)
    expect(
      settingsInputSchema.safeParse({
        ...base,
        availableMinByWeekday: Array(7).fill(0),
      }).success,
    ).toBe(false)
    expect(
      settingsInputSchema.safeParse({ ...base, availableMinByWeekday: [60] })
        .success,
    ).toBe(false)
  })
})
