import { format } from 'date-fns'

import { dayIndex } from './day-index'
import { formatDueDistance } from './format'
import { dateString, newSafeDate, newSafeDateTime } from './helpers'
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
export const DUE_PICKER_KEY_HINT = '← → day · ↑ ↓ week · ↵ save · t time · Esc'
export const DUE_PICKER_TIME_KEY_HINT = '← → ↑ ↓ slot · ↵ save · t date · Esc'

export type DueTab = 'date' | 'time'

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

// "4:00 PM" from a stored "16:00".
export const formatClock = (time: string): string =>
  format(newSafeDateTime('2000-1-1', time), 'h:mm a')

// Header's right side: "Wed, Dec 23 · 3 days ago", plus " · 4:00 PM" when
// the task has a due-time.
export function dueSummary(
  due: Date,
  today: Date,
  dueTime: string | null = null,
): string {
  const base = `${format(due, 'EEE, LLL d')} · ${formatDueDistance(dayIndex(due, today))}`
  return dueTime ? `${base} · ${formatClock(dueTime)}` : base
}

// The Time tab's own label: "Time · 4:00 PM" or "Time · No time".
export const timeTabLabel = (dueTime: string | null): string =>
  `Time · ${dueTime ? formatClock(dueTime) : 'No time'}`

// Columns in the Time tab's slot grid (↑/↓ move a whole row).
export const TIME_SLOT_COLUMNS = 3

// Half-hour slots from 8:00 AM to 11:30 PM. A due-time off that grid
// (say 7:15) is slotted in where it sorts, so the current time always
// shows selected.
export function timeSlots(current: string | null): string[] {
  const slots: string[] = []
  for (let h = 8; h < 24; h++) {
    for (const m of ['00', '30']) slots.push(`${String(h).padStart(2, '0')}:${m}`)
  }
  if (current && !slots.includes(current)) {
    slots.push(current)
    slots.sort()
  }
  return slots
}

// Keyboard moves over the slot grid, clamped at either end.
export function moveSlot(index: number, key: DueMoveKey, count: number): number {
  const step = {
    left: -1,
    right: 1,
    up: -TIME_SLOT_COLUMNS,
    down: TIME_SLOT_COLUMNS,
  }[key]
  return Math.min(count - 1, Math.max(0, index + step))
}

// The toast after a move: "Moved to today" / "Moved to tomorrow" (like the
// row menu's "Due today"), otherwise "Moved to Mon Dec 28".
export function movedMessage(landed: Date, today: Date): string {
  const diff = dayIndex(landed, today)
  if (diff === 0) return 'Moved to today'
  if (diff === 1) return 'Moved to tomorrow'
  return `Moved to ${format(landed, 'EEE LLL d')}`
}

// "today" / "tomorrow" / "Mon Dec 28", for the time toast.
const dayPhrase = (d: Date, today: Date): string => {
  const diff = dayIndex(d, today)
  if (diff === 0) return 'today'
  if (diff === 1) return 'tomorrow'
  return format(d, 'EEE LLL d')
}

// The toast after a time pick: "Due today at 5:00 PM" or "Time cleared".
export function timeSetMessage(
  due: Date,
  time: string | null,
  today: Date,
): string {
  return time ? `Due ${dayPhrase(due, today)} at ${formatClock(time)}` : 'Time cleared'
}

// Saving a time keeps the due date and everything else; null clears it.
export function planDueTimeMove(task: Task, time: string | null): TaskInput {
  return { ...taskToInput(task), dueTime: time }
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
