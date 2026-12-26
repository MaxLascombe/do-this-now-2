import { format } from 'date-fns'

import { dayIndex } from './day-index'
import { formatDueDistance } from './format'
import { dateString, newSafeDate } from './helpers'
import {
  normalizeRepeatExceptions,
  repeatUntilBeforeDue,
  taskToInput,
} from './task-input'
import type { TaskInput } from './task-input'
import type { Task } from './types'

// The Quick Due Picker (CONTEXT.md): the calendar and chip math both
// platforms render from, so the web popover / bottom sheet and the iOS
// sheet show identical days, chips and copy. Pure: every function takes
// the user's `today` (local midnight) instead of reading the clock.

const atMidnight = (d: Date): Date =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate())

const addDays = (d: Date, n: number): Date =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

export const sameDay = (a: Date, b: Date): boolean =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate()

// Sun–Sat column headers.
export const DUE_PICKER_WEEKDAYS = [
  'Su',
  'Mo',
  'Tu',
  'We',
  'Th',
  'Fr',
  'Sa',
] as const

export const DUE_PICKER_EYEBROW = 'Due date'
export const DUE_PICKER_KEY_HINT = '← → day · ↑ ↓ week · ↵ save · Esc close'

// A calendar month, 0-based like Date#getMonth.
export type PickerMonth = { year: number; month: number }

export const monthOf = (d: Date): PickerMonth => ({
  year: d.getFullYear(),
  month: d.getMonth(),
})

export const shiftMonth = (m: PickerMonth, delta: number): PickerMonth =>
  monthOf(new Date(m.year, m.month + delta, 1))

// "December 2026"
export const monthLabel = (m: PickerMonth): string =>
  format(new Date(m.year, m.month, 1), 'LLLL yyyy')

export type DueCell =
  | { kind: 'blank'; key: string }
  | {
      kind: 'day'
      key: string
      date: Date
      day: number
      isDue: boolean
      isToday: boolean
      isPast: boolean
      // Screen-reader name: "Monday, December 28".
      label: string
    }

// The month as a Sun–Sat grid: leading blanks up to the 1st's weekday,
// then every day of the month (no trailing blanks — the grid just ends).
export function monthGrid(
  m: PickerMonth,
  opts: { due: Date; today: Date },
): DueCell[] {
  const first = new Date(m.year, m.month, 1)
  const days = new Date(m.year, m.month + 1, 0).getDate()
  const today = atMidnight(opts.today)
  const cells: DueCell[] = []
  for (let i = 0; i < first.getDay(); i++) {
    cells.push({ kind: 'blank', key: `b${i}` })
  }
  for (let n = 1; n <= days; n++) {
    const date = new Date(m.year, m.month, n)
    cells.push({
      kind: 'day',
      key: dateString(date),
      date,
      day: n,
      isDue: sameDay(date, opts.due),
      isToday: sameDay(date, today),
      isPast: date.getTime() < today.getTime(),
      label: format(date, 'EEEE, LLLL d'),
    })
  }
  return cells
}

export type DueChip = { label: string; date: Date; active: boolean }

// The next Monday strictly after `today` (a Monday's "Next Mon" is a week out).
export const nextMonday = (today: Date): Date => {
  const dow = today.getDay()
  return addDays(today, ((8 - dow) % 7) || 7)
}

// Today, Tomorrow, +1 wk, Next Mon — relative to the user's today. The one
// matching the current due is `active` (drawn filled).
export function dueChips(today: Date, due: Date): DueChip[] {
  const t = atMidnight(today)
  const chips: Array<[string, Date]> = [
    ['Today', t],
    ['Tomorrow', addDays(t, 1)],
    ['+1 wk', addDays(t, 7)],
    ['Next Mon', nextMonday(t)],
  ]
  return chips.map(([label, date]) => ({
    label,
    date,
    active: sameDay(date, due),
  }))
}

export type DueMoveKey = 'left' | 'right' | 'up' | 'down'

// Keyboard moves over the grid: ←/→ a day, ↑/↓ a week. Crossing a month
// edge is fine — the caller follows the highlight with `monthOf`.
export function moveHighlight(d: Date, key: DueMoveKey): Date {
  const step = { left: -1, right: 1, up: -7, down: 7 }[key]
  return addDays(d, step)
}

// Maps a DOM KeyboardEvent.key to a move (web only; touch has no keys).
export function moveKeyFor(key: string): DueMoveKey | null {
  switch (key) {
    case 'ArrowLeft':
      return 'left'
    case 'ArrowRight':
      return 'right'
    case 'ArrowUp':
      return 'up'
    case 'ArrowDown':
      return 'down'
    default:
      return null
  }
}

// Header's right side: "Wed, Dec 23 · 3 days ago".
export function dueSummary(due: Date, today: Date): string {
  return `${format(due, 'EEE, LLL d')} · ${formatDueDistance(dayIndex(due, today))}`
}

// The toast after a move: "Moved to today" / "Moved to tomorrow" (like the
// row menu's "Due today"), otherwise "Moved to Mon Dec 28".
export function movedMessage(landed: Date, today: Date): string {
  const diff = dayIndex(landed, today)
  if (diff === 0) return 'Moved to today'
  if (diff === 1) return 'Moved to tomorrow'
  return `Moved to ${format(landed, 'EEE LLL d')}`
}

export type DueMovePlan =
  | { ok: true; input: TaskInput; landsOn: Date }
  | { ok: false; error: string }

// What saving `date` as the task's due would send. Keeps dueTime and every
// other field (taskToInput). A repeating task whose Repeat until falls
// before the date can't move (the schema's own rule, with its message). A
// date inside an Except range lands past it, as the server would place it,
// so the optimistic row and the toast both show where it really goes.
export function planDueMove(task: Task, date: Date): DueMovePlan {
  const moved: TaskInput = { ...taskToInput(task), due: dateString(date) }
  if (repeatUntilBeforeDue(moved)) {
    return { ok: false, error: 'Repeat until must be on or after the due date.' }
  }
  const input = normalizeRepeatExceptions(moved)
  return { ok: true, input, landsOn: newSafeDate(input.due) }
}
