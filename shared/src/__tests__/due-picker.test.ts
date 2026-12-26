import { describe, expect, it } from 'vitest'

import {
  dueChips,
  dueSummary,
  monthGrid,
  monthLabel,
  moveHighlight,
  moveKeyFor,
  movedMessage,
  nextMonday,
  moveSlot,
  planDueMove,
  planDueTimeMove,
  shiftMonth,
  timeSetMessage,
  timeSlots,
  timeTabLabel,
} from '../due-picker'
import { makeTask } from './_factories'

// Saturday, Dec 26 2026 — the design's "today".
const TODAY = new Date(2026, 11, 26)
const d = (y: number, m: number, day: number) => new Date(y, m - 1, day)
const ymd = (x: Date) => `${x.getFullYear()}-${x.getMonth() + 1}-${x.getDate()}`

describe('monthGrid', () => {
  it('leads with blanks up to the weekday of the 1st (Sun–Sat)', () => {
    // Dec 1 2026 is a Tuesday → two blanks (Su, Mo).
    const cells = monthGrid({ year: 2026, month: 11 }, { due: TODAY, today: TODAY })
    expect(cells.slice(0, 2).every((c) => c.kind === 'blank')).toBe(true)
    expect(cells[2]).toMatchObject({ kind: 'day', day: 1 })
    expect(cells).toHaveLength(2 + 31)
  })

  it('has no blanks when the month starts on a Sunday', () => {
    // Nov 1 2026 is a Sunday.
    const cells = monthGrid({ year: 2026, month: 10 }, { due: TODAY, today: TODAY })
    expect(cells[0]).toMatchObject({ kind: 'day', day: 1 })
    expect(cells).toHaveLength(30)
  })

  it('handles leap Februaries', () => {
    const cells = monthGrid({ year: 2028, month: 1 }, { due: TODAY, today: TODAY })
    expect(cells.filter((c) => c.kind === 'day')).toHaveLength(29)
  })

  it('marks the due day, today and past days', () => {
    const cells = monthGrid(
      { year: 2026, month: 11 },
      { due: d(2026, 12, 23), today: TODAY },
    )
    const day = (n: number) =>
      cells.find((c) => c.kind === 'day' && c.day === n) as Extract<
        (typeof cells)[number],
        { kind: 'day' }
      >
    expect(day(23)).toMatchObject({ isDue: true, isPast: true, isToday: false })
    expect(day(26)).toMatchObject({ isDue: false, isPast: false, isToday: true })
    expect(day(27)).toMatchObject({ isPast: false, isToday: false })
    expect(day(28).label).toBe('Monday, December 28')
  })
})

describe('dueChips', () => {
  it('offers Today, Tomorrow, +1 wk, Next Mon relative to today', () => {
    const chips = dueChips(TODAY, d(2026, 12, 23))
    expect(chips.map((c) => c.label)).toEqual([
      'Today',
      'Tomorrow',
      '+1 wk',
      'Next Mon',
    ])
    expect(chips.map((c) => ymd(c.date))).toEqual([
      '2026-12-26',
      '2026-12-27',
      '2027-1-2',
      '2026-12-28',
    ])
    expect(chips.some((c) => c.active)).toBe(false)
  })

  it('fills the chip matching the current due', () => {
    const chips = dueChips(TODAY, d(2026, 12, 27))
    expect(chips.filter((c) => c.active).map((c) => c.label)).toEqual([
      'Tomorrow',
    ])
  })

  it('ignores the time of day on today', () => {
    const chips = dueChips(new Date(2026, 11, 26, 18, 30), TODAY)
    expect(chips[0]).toMatchObject({ label: 'Today', active: true })
  })
})

describe('nextMonday', () => {
  it('is the Monday strictly after today', () => {
    expect(ymd(nextMonday(d(2026, 12, 26)))).toBe('2026-12-28') // Sat
    expect(ymd(nextMonday(d(2026, 12, 27)))).toBe('2026-12-28') // Sun
    expect(ymd(nextMonday(d(2026, 12, 28)))).toBe('2027-1-4') // Mon → a week
    expect(ymd(nextMonday(d(2026, 12, 29)))).toBe('2027-1-4') // Tue
  })
})

describe('moveHighlight', () => {
  it('moves a day with ←/→ and a week with ↑/↓', () => {
    expect(ymd(moveHighlight(TODAY, 'left'))).toBe('2026-12-25')
    expect(ymd(moveHighlight(TODAY, 'right'))).toBe('2026-12-27')
    expect(ymd(moveHighlight(TODAY, 'up'))).toBe('2026-12-19')
    expect(ymd(moveHighlight(TODAY, 'down'))).toBe('2027-1-2')
  })

  it('crosses month and DST edges by calendar day', () => {
    expect(ymd(moveHighlight(d(2027, 3, 1), 'left'))).toBe('2027-2-28')
    // US DST starts Mar 14 2027: a 23-hour day must still step one date.
    expect(ymd(moveHighlight(d(2027, 3, 14), 'right'))).toBe('2027-3-15')
    expect(ymd(moveHighlight(d(2027, 3, 10), 'down'))).toBe('2027-3-17')
  })

  it('maps arrow keys and nothing else', () => {
    expect(moveKeyFor('ArrowLeft')).toBe('left')
    expect(moveKeyFor('ArrowDown')).toBe('down')
    expect(moveKeyFor('Enter')).toBeNull()
  })
})

describe('months and labels', () => {
  it('shifts months across years', () => {
    expect(shiftMonth({ year: 2026, month: 11 }, 1)).toEqual({ year: 2027, month: 0 })
    expect(shiftMonth({ year: 2027, month: 0 }, -1)).toEqual({ year: 2026, month: 11 })
    expect(monthLabel({ year: 2026, month: 11 })).toBe('December 2026')
  })

  it('summarises the current due like the design', () => {
    expect(dueSummary(d(2026, 12, 23), TODAY)).toBe('Wed, Dec 23 · 3 days ago')
    expect(dueSummary(d(2026, 12, 27), TODAY)).toBe('Sun, Dec 27 · tomorrow')
  })

  it('says where the task moved', () => {
    expect(movedMessage(d(2026, 12, 28), TODAY)).toBe('Moved to Mon Dec 28')
    expect(movedMessage(TODAY, TODAY)).toBe('Moved to today')
    expect(movedMessage(d(2026, 12, 27), TODAY)).toBe('Moved to tomorrow')
  })
})

describe('planDueMove', () => {
  it('changes only the due date, keeping dueTime', () => {
    const task = makeTask({ due: '2026-12-23', dueTime: '09:30', timeFrame: 10 })
    const plan = planDueMove(task, d(2026, 12, 28))
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.input.due).toBe('2026-12-28')
    expect(plan.input.dueTime).toBe('09:30')
    expect(plan.input.title).toBe(task.title)
    expect(ymd(plan.landsOn)).toBe('2026-12-28')
  })

  it('refuses a repeating task moved past its Repeat until', () => {
    const task = makeTask({
      repeat: 'Daily',
      due: '2026-12-23',
      repeatUntil: '2026-12-31',
      timeFrame: 10,
    })
    expect(planDueMove(task, d(2027, 1, 2))).toEqual({
      ok: false,
      error: 'Repeat until must be on or after the due date.',
    })
    expect(planDueMove(task, d(2026, 12, 31)).ok).toBe(true)
  })

  it('lands past an Except range, where the server would put it', () => {
    const task = makeTask({
      repeat: 'Daily',
      due: '2026-12-23',
      timeFrame: 10,
      repeatExceptions: [{ start: '2026-12-28', end: '2026-12-31' }],
    })
    const plan = planDueMove(task, d(2026, 12, 29))
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.input.due).toBe('2027-1-1')
    expect(ymd(plan.landsOn)).toBe('2027-1-1')
  })

  it('moves a Child like any task', () => {
    const task = makeTask({ timeFrame: 0, timekeeperId: 'keeper', due: '2026-12-23' })
    const plan = planDueMove(task, TODAY)
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.input.timekeeperId).toBe('keeper')
  })
})

describe('time tab', () => {
  it('offers half-hour slots from 8 AM to 11:30 PM', () => {
    const slots = timeSlots(null)
    expect(slots[0]).toBe('08:00')
    expect(slots.at(-1)).toBe('23:30')
    expect(slots).toHaveLength(32)
  })

  it('slots an off-grid current time in where it sorts', () => {
    const slots = timeSlots('07:15')
    expect(slots[0]).toBe('07:15')
    expect(slots).toHaveLength(33)
    expect(timeSlots('16:00')).toHaveLength(32)
  })

  it('moves a slot or a row, clamped', () => {
    expect(moveSlot(4, 'right', 32)).toBe(5)
    expect(moveSlot(4, 'down', 32)).toBe(7)
    expect(moveSlot(1, 'up', 32)).toBe(0)
    expect(moveSlot(31, 'right', 32)).toBe(31)
  })

  it('labels the tab, the header and the toast', () => {
    expect(timeTabLabel('16:00')).toBe('Time · 4:00 PM')
    expect(timeTabLabel(null)).toBe('Time · No time')
    expect(dueSummary(TODAY, TODAY, '16:00')).toBe('Sat, Dec 26 · today · 4:00 PM')
    expect(timeSetMessage(TODAY, '17:00', TODAY)).toBe('Due today at 5:00 PM')
    expect(timeSetMessage(d(2026, 12, 28), '09:30', TODAY)).toBe(
      'Due Mon Dec 28 at 9:30 AM',
    )
    expect(timeSetMessage(TODAY, null, TODAY)).toBe('Time cleared')
  })

  it('saves only the time, or clears it', () => {
    const task = makeTask({ due: '2026-12-26', dueTime: '16:00', timeFrame: 5 })
    expect(planDueTimeMove(task, '17:30')).toMatchObject({
      due: '2026-12-26',
      dueTime: '17:30',
    })
    expect(planDueTimeMove(task, null).dueTime).toBeNull()
  })
})
