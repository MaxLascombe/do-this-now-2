import { describe, expect, it } from 'vitest'

import {
  buildDayPlan,
  describeDayWin,
  describeLeftOut,
  layoutDayPlan,
} from '../day-plan'
import { makeTask } from './_factories'

const at = (h: number, m = 0) => new Date(2026, 4, 1, h, m)
const progress = {
  done: 0,
  lives: 0,
  todo: 90,
  workdayStartMin: 8 * 60,
  workdayEndMin: 23 * 60,
}
const task = (id: string, timeFrame: number, over = {}) =>
  makeTask({ id, timeFrame, ...over })

describe('buildDayPlan', () => {
  it('lays tasks end to end from now, in the given order', () => {
    const plan = buildDayPlan({
      tasks: [task('b', 30), task('a', 60)],
      progress,
      now: at(10, 15),
    })
    expect(plan.blocks.map((b) => [b.task.id, b.startMin, b.endMin])).toEqual([
      ['b', 615, 645],
      ['a', 645, 705],
    ])
  })

  it('wins at the end of the block that reaches the target', () => {
    const plan = buildDayPlan({
      tasks: [task('a', 60), task('b', 60), task('c', 60)],
      progress,
      now: at(10),
    })
    expect(plan.win).toEqual({ kind: 'at', minutesOfDay: 720, block: 1 })
  })

  it('counts done minutes and Lives toward the win', () => {
    const plan = buildDayPlan({
      tasks: [task('a', 60), task('b', 60)],
      progress: { ...progress, done: 20, lives: 10 },
      now: at(10),
    })
    expect(plan.win).toMatchObject({ kind: 'at', minutesOfDay: 660 })
  })

  it('a started task takes its remaining time but credits its whole plan', () => {
    const plan = buildDayPlan({
      tasks: [task('a', 90, { timerAccumulatedSeconds: 60 * 60 })],
      progress,
      now: at(10),
    })
    expect(plan.blocks[0].minutes).toBe(30)
    expect(plan.win).toMatchObject({ kind: 'at', minutesOfDay: 630 })
  })

  it('credits every occurrence an over-target fixed repeat catches up', () => {
    const plan = buildDayPlan({
      tasks: [
        task('a', 30, {
          repeat: 'Daily',
          timeframeType: 'fixed',
          timerAccumulatedSeconds: 95 * 60,
        }),
      ],
      progress,
      now: at(10),
    })
    expect(plan.win).toMatchObject({ kind: 'at', minutesOfDay: 600 })
  })

  it('gives a Child no time and no credit', () => {
    const plan = buildDayPlan({
      tasks: [
        task('child', 0, { timekeeperId: 'k', timerAccumulatedSeconds: 9999 }),
      ],
      progress,
      now: at(10),
    })
    expect(plan.blocks[0].minutes).toBe(0)
    expect(plan.win).toEqual({ kind: 'short', minutes: 90 })
  })

  it('starts at wake-up when that is still ahead', () => {
    const plan = buildDayPlan({
      tasks: [task('a', 30)],
      progress,
      now: at(6),
    })
    expect(plan.blocks[0].startMin).toBe(480)
    expect(layoutDayPlan(plan).nowTop).toBeNull()
  })

  it('cuts off at bedtime: no credit, and later tasks are left out', () => {
    const plan = buildDayPlan({
      tasks: [task('a', 30), task('b', 60), task('c', 10)],
      progress,
      now: at(22),
    })
    expect(plan.blocks.map((b) => [b.endMin, b.cutOff])).toEqual([
      [1350, false],
      [1380, true],
    ])
    expect(plan.leftOut).toBe(1)
    expect(plan.win).toEqual({ kind: 'short', minutes: 60 })
  })

  it('plans to midnight when already past bedtime', () => {
    const plan = buildDayPlan({
      tasks: [task('a', 30)],
      progress,
      now: at(23, 15),
    })
    expect(plan.endMin).toBe(1440)
    expect(plan.blocks[0].cutOff).toBe(false)
  })

  it('a day already won has no line; snoozed tasks are skipped', () => {
    const plan = buildDayPlan({
      tasks: [
        task('z', 30, { snooze: new Date(Date.now() + 3_600_000) }),
        task('a', 30),
      ],
      progress: { ...progress, done: 90 },
      now: at(10),
    })
    expect(plan.blocks.map((b) => b.task.id)).toEqual(['a'])
    expect(plan.win).toEqual({ kind: 'won' })
    expect(layoutDayPlan(plan).winTop).toBeNull()
  })
})

describe('layoutDayPlan', () => {
  const plan = buildDayPlan({
    tasks: [
      task('a', 60),
      task('b', 30),
      // Zero-length, ending at the same minute as the winning block.
      task('child', 0, { timekeeperId: 'k' }),
      task('c', 5),
      task('d', 120),
    ],
    progress,
    now: at(10, 20),
  })
  const layout = layoutDayPlan(plan)

  it('never overlaps blocks, and keeps short ones readable', () => {
    layout.blocks.forEach((b, i) => {
      expect(b.height).toBeGreaterThanOrEqual(30)
      const next = layout.blocks.at(i + 1)
      if (next) expect(next.top).toBeGreaterThanOrEqual(b.top + b.height)
    })
  })

  it('puts the win line between the winning block and the next', () => {
    const [, b, child] = layout.blocks
    expect(layout.winTop).toBeGreaterThan(b.top + b.height)
    expect(layout.winTop).toBeLessThan(child.top)
  })

  it('keeps hour lines in order, aligned with the blocks they cross', () => {
    const tops = layout.hours.map((h) => h.top)
    expect(tops).toEqual([...tops].sort((x, y) => x - y))
    const eleven = layout.hours.find((h) => h.min === 660)
    const a = layout.blocks[0]
    // 11:00 is 40 minutes into the 60-minute block that starts at 10:20.
    expect(eleven?.top).toBeCloseTo(a.top + (a.height * 40) / 60)
    expect(layout.hours.at(-1)).toEqual({ min: 1380, top: layout.height })
  })
})

describe('copy', () => {
  it('says when the day is won, or how far short it falls', () => {
    expect(describeDayWin({ kind: 'won' })).toBe('Day already won')
    expect(describeDayWin({ kind: 'at', minutesOfDay: 1440, block: 0 })).toBe(
      'Win the day at 00:00',
    )
    expect(describeDayWin({ kind: 'short', minutes: 80 })).toBe(
      '1h20 short of winning by bedtime',
    )
    expect(describeLeftOut(0)).toBeNull()
    expect(describeLeftOut(1)).toBe("1 more task doesn't fit before bedtime")
  })
})
