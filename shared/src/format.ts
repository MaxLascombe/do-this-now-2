import { format } from 'date-fns'

import { dayIndex, startOfToday } from './day-index'
import { newSafeDate, newSafeDateTime } from './helpers'
import type { RepeatOption, RepeatUnit, RepeatWeekdays } from './task-input'
import { minutesToHours } from './time'
import type { Task } from './types'

const WEEKDAY_SHORT = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'] as const

/**
 * Human-readable label for a task's repeat config. Returns null when the
 * task does not repeat, so callers can skip rendering entirely.
 *
 *   'No Repeat'              → null
 *   'Daily' / 'Weekly' / ... → 'daily', 'weekly', ...
 *   'Custom' every 1 day     → 'daily'
 *   'Custom' every 3 weeks   → '3 weeks'
 *   'Custom' weekly on M/W/F → 'weekly: mo, we, fr'
 */
export function formatRepeat(
  repeat: RepeatOption | string,
  repeatInterval: number,
  repeatUnit: RepeatUnit | string,
  repeatWeekdays: readonly boolean[] | RepeatWeekdays,
  // Rolling (CONTEXT.md) appends " · rolling" to whatever label results.
  rolling: boolean = false,
  // Repeat until (CONTEXT.md) appends " until Mar 3" (with the year when
  // it isn't this year's).
  repeatUntil: string | null = null,
  today: Date = startOfToday(),
): string | null {
  const base = formatRepeatBase(
    repeat,
    repeatInterval,
    repeatUnit,
    repeatWeekdays,
  )
  if (base === null) return null
  const withRolling = rolling ? `${base} · rolling` : base
  return repeatUntil
    ? `${withRolling} until ${formatRepeatUntil(repeatUntil, today)}`
    : withRolling
}

// "Mar 3", or "Mar 3, 2027" outside the current year.
export function formatRepeatUntil(
  repeatUntil: string,
  today: Date = startOfToday(),
): string {
  const d = newSafeDate(repeatUntil)
  return format(
    d,
    d.getFullYear() === today.getFullYear() ? 'LLL d' : 'LLL d, yyyy',
  )
}

function formatRepeatBase(
  repeat: RepeatOption | string,
  repeatInterval: number,
  repeatUnit: RepeatUnit | string,
  repeatWeekdays: readonly boolean[] | RepeatWeekdays,
): string | null {
  if (repeat === 'No Repeat') return null

  if (repeat === 'Custom') {
    let suffix = ''
    if (repeatUnit === 'week' && repeatWeekdays.some((x) => x)) {
      suffix =
        ': ' +
        repeatWeekdays
          .map((x, i) => (x ? WEEKDAY_SHORT[i] : ''))
          .filter((x) => x)
          .join(', ')
    }
    const singular = repeatUnit === 'day' ? 'daily' : `${repeatUnit}ly`
    const base =
      repeatInterval > 1 ? `${repeatInterval} ${repeatUnit}s` : singular
    return (base + suffix).toLowerCase()
  }

  return repeat.toLowerCase()
}

/**
 * Status text for the progress bar:
 *   - before 8:30am with nothing done → 'Ahead of schedule' (the workday
 *     hasn't started; "on schedule" misreads as neutral when it should be
 *     positive)
 *   - done > shouldBeDone → 'Xh Ym ahead of schedule'
 *   - done < shouldBeDone → 'Xh Ym behind schedule'
 *   - exact tie during the workday → 'On schedule'
 */
export function formatScheduleStatus(opts: {
  done: number
  shouldBeDone: number
  isBeforeWorkday: boolean
  /** Drop the trailing " of schedule" for tight spaces (e.g. a status pill). */
  short?: boolean
}): string {
  const { done, shouldBeDone, isBeforeWorkday, short } = opts
  const diff = done - shouldBeDone
  if (isBeforeWorkday && diff === 0) return short ? 'Ahead' : 'Ahead of schedule'
  if (diff > 0)
    return `${minutesToHours(Math.floor(diff))} ahead${short ? '' : ' of schedule'}`
  if (diff < 0)
    return `${minutesToHours(Math.ceil(-diff))} behind${short ? '' : ' schedule'}`
  return 'On schedule'
}

// Relative phrase for a count of whole days from today, as used by the
// TaskForm due-date preview: -1 → 'yesterday', negatives → 'n days ago',
// 0 → 'today', 1 → 'tomorrow', positives → 'in n days'.
export const formatDueDistance = (dayDiff: number): string => {
  if (dayDiff === -1) return 'yesterday'
  if (dayDiff < 0) return `${Math.abs(dayDiff)} days ago`
  if (dayDiff === 0) return 'today'
  if (dayDiff === 1) return 'tomorrow'
  return `in ${dayDiff} days`
}

/**
 * Human-readable label for a task's due date. Returns null if `due` can't
 * be parsed (shouldn't happen — schema enforces YYYY-M-D, but the History
 * page renders archived snapshots that may predate the constraint).
 *
 *   today    → 'Today' (or the time-of-day, when dueTime is set —
 *              "4:00 AM" / "7:00 PM" — since the date is implicit)
 *   today+1  → 'Tomorrow'
 *   today-1  → 'Yesterday'
 *   other    → 'Wed Mar 5' (date-fns `iii LLL d`)
 *
 * Optional `today` arg lets callers pass an SSR-safe / tz-aware reference
 * date. When omitted, defaults to the runtime's local midnight — fine for
 * client-only render paths.
 */
export function formatDueLabel(
  due: string,
  dueTime?: string | null,
  today?: Date,
): string | null {
  try {
    const dueDate = newSafeDate(due)
    const ref = today ?? new Date()
    const y = ref.getFullYear()
    const m = ref.getMonth()
    const d = ref.getDate()
    const t = dueDate.getTime()
    // Build the neighbouring days as calendar dates, not via ±24h: a DST
    // transition day is 23 or 25 hours long, so the ms offset misses.
    if (t === new Date(y, m, d).getTime()) {
      if (dueTime) return format(newSafeDateTime(due, dueTime), 'h:mm a')
      return 'Today'
    }
    if (t === new Date(y, m, d + 1).getTime()) return 'Tomorrow'
    if (t === new Date(y, m, d - 1).getTime()) return 'Yesterday'
    return format(dueDate, 'iii LLL d')
  } catch {
    return null
  }
}

// Relative label for a count of whole days in the past, as used by the
// History page's day picker: 0 → 'today', 1 → '1 day ago', n → 'n days ago'.
export const formatDaysAgo = (daysAgo: number): string =>
  daysAgo === 0 ? 'today' : daysAgo === 1 ? '1 day ago' : `${daysAgo} days ago`

export type DueGroupLabel = {
  label: string
  eyebrow: string
  overdueSuffix: string | null
}

// Day-grouping header for the tasks list: overdue days show the weekday with
// an "n days overdue" tag, otherwise Today / Tomorrow / the weekday.
export const dueGroupLabel = (due: string, today?: Date): DueGroupLabel => {
  const d = newSafeDate(due)
  const idx = dayIndex(d, today)
  if (idx < 0) {
    const days = Math.abs(idx)
    return {
      label: format(d, 'EEEE'),
      eyebrow: format(d, 'LLL d'),
      overdueSuffix: `${days} day${days === 1 ? '' : 's'} overdue`,
    }
  }
  if (idx === 0)
    return { label: 'Today', eyebrow: format(d, 'EEEE, LLL d'), overdueSuffix: null }
  if (idx === 1)
    return {
      label: 'Tomorrow',
      eyebrow: format(d, 'EEEE, LLL d'),
      overdueSuffix: null,
    }
  return { label: format(d, 'EEEE'), eyebrow: format(d, 'LLL d'), overdueSuffix: null }
}

// Tasks-list page eyebrow: "{total} active · {n} this week", where this week
// is the current Sunday-to-Saturday calendar window.
export const tasksListEyebrow = (
  tasks: Array<Pick<Task, 'due'>>,
  today: Date = startOfToday(),
): string => {
  const weekStart = new Date(today)
  weekStart.setDate(weekStart.getDate() - weekStart.getDay())
  const weekEnd = new Date(weekStart)
  weekEnd.setDate(weekEnd.getDate() + 7)
  const thisWeek = tasks.filter((t) => {
    const d = newSafeDate(t.due)
    return d >= weekStart && d < weekEnd
  }).length
  return `${tasks.length} active · ${thisWeek} this week`
}

// Accessible label for a task's snooze chip; null when never snoozed.
export function formatSnoozeCount(count: number | undefined): string | null {
  if (!count || count <= 0) return null
  return `snoozed ${count} ${count === 1 ? 'time' : 'times'}`
}

// Whole medians stay whole, a between-two median keeps one decimal.
export function formatMedianSnoozes(median: number | null | undefined): string {
  if (median === null || median === undefined) return '—'
  return Number.isInteger(median) ? String(median) : median.toFixed(1)
}
