import { z } from 'zod'

// Repeat exceptions (CONTEXT.md "Except"): inclusive calendar-day ranges
// during which a repeating task skips its occurrences — "skip my workouts
// while I'm away Jul 1–14". A single day is a range whose start equals its
// end. Dates use the app's YYYY-M-D day keys, which are already the user's
// local calendar days, so every comparison here is by calendar day and
// never by instant.
//
// This module is dependency-free on purpose (helpers.ts imports it to wrap
// nextOccurrence), so it parses day keys itself.

export type RepeatException = { start: string; end: string }

// Same rule as ymdSchema in task-input.ts (kept local to avoid an import
// cycle): YYYY-M-D digits only, a real calendar date.
const dayKeySchema = z.string().refine(
  (s) => {
    if (!/^\d+-\d+-\d+$/.test(s)) return false
    const [y, m, d] = s.split('-').map((p) => parseInt(p))
    if (y < 1970 || y > 9999) return false
    const dt = new Date(y, m - 1, d)
    return (
      dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
    )
  },
  { message: 'Date must be a valid YYYY-M-D string' },
)

export const repeatExceptionSchema = z.object({
  start: dayKeySchema,
  end: dayKeySchema,
})

// Optional so an older client that doesn't know the field can't wipe the
// stored ranges on edit: absent on update keeps what's stored, absent on
// create means none. At most 50 ranges — far more than anyone plans ahead;
// the cap only bounds the skip walk.
export const repeatExceptionsSchema = z
  .array(repeatExceptionSchema)
  .max(50)
  .optional()

// A comparable integer for a calendar day: 2026-7-1 → 20260701. Works for
// both day keys and local-midnight Dates, and is immune to DST because no
// instant arithmetic is involved.
const ord = (y: number, m: number, d: number) => y * 10000 + m * 100 + d
const keyOrd = (key: string) => {
  const [y, m, d] = key.split('-').map((p) => parseInt(p))
  return ord(y, m, d)
}
const dateOrd = (date: Date) =>
  ord(date.getFullYear(), date.getMonth() + 1, date.getDate())

const keyToDate = (key: string) => {
  const [y, m, d] = key.split('-').map((p) => parseInt(p))
  return new Date(y, m - 1, d)
}
const toKey = (date: Date) =>
  `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`

// The first range (in stored order) that contains `date`, or undefined.
export function findExceptionRange(
  date: Date,
  ranges: ReadonlyArray<RepeatException> | null | undefined,
): RepeatException | undefined {
  if (!ranges || ranges.length === 0) return undefined
  const o = dateOrd(date)
  return ranges.find((r) => keyOrd(r.start) <= o && o <= keyOrd(r.end))
}

export const isInExceptionRange = (
  date: Date,
  ranges: ReadonlyArray<RepeatException> | null | undefined,
): boolean => findExceptionRange(date, ranges) !== undefined

export type SkipOptions = {
  // Rolling tasks resume the day after the range (or the next day the
  // repeat rule allows); anchored tasks keep their schedule and simply
  // drop the occurrences that fall inside.
  rolling: boolean
  // The occurrence after `from` under the task's repeat rule.
  step: (from: Date) => Date | undefined
  // Whether the repeat rule allows an occurrence on `date` at all (weekday
  // patterns); used by Rolling to pick the first valid day after a range.
  fitsRule: (date: Date) => boolean
}

// Walk guard: a daily task inside a year-long range takes ~365 steps.
const MAX_SKIP_STEPS = 5000

// Move `date` past every exception range it falls into. Back-to-back or
// overlapping ranges are handled by re-checking after each move. Returns
// `date` untouched when it's outside every range.
export function skipExceptionDates(
  date: Date | undefined,
  ranges: ReadonlyArray<RepeatException> | null | undefined,
  opts: SkipOptions,
): Date | undefined {
  if (date === undefined || !ranges || ranges.length === 0) return date
  let d: Date | undefined = date
  for (let i = 0; i < MAX_SKIP_STEPS && d !== undefined; i++) {
    const range = findExceptionRange(d, ranges)
    if (!range) return d
    if (opts.rolling) {
      const end = keyToDate(range.end)
      const after = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1)
      d = opts.fitsRule(after) ? after : opts.step(after)
    } else {
      d = opts.step(d)
    }
  }
  return d
}

// Tidy a list for storage: start ≤ end (swapped if reversed), exact
// duplicates dropped, sorted by start then end. Overlaps are kept as the
// user entered them — they're harmless and keep the list recognizable.
export function sanitizeRepeatExceptions(
  ranges: ReadonlyArray<RepeatException> | null | undefined,
): RepeatException[] {
  if (!ranges) return []
  const out: RepeatException[] = []
  const seen = new Set<string>()
  for (const r of ranges) {
    const ordered = keyOrd(r.start) <= keyOrd(r.end)
    const start = ordered ? r.start : r.end
    const end = ordered ? r.end : r.start
    // Normalize to unpadded keys so '2026-07-01' and '2026-7-1' dedupe.
    const norm = {
      start: toKey(keyToDate(start)),
      end: toKey(keyToDate(end)),
    }
    const k = `${norm.start}|${norm.end}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push(norm)
  }
  return out.sort(
    (x, y) => keyOrd(x.start) - keyOrd(y.start) || keyOrd(x.end) - keyOrd(y.end),
  )
}

// Ranges that still matter on `today` (not yet over), in date order.
export const upcomingRepeatExceptions = (
  ranges: ReadonlyArray<RepeatException> | null | undefined,
  today: Date,
): RepeatException[] =>
  sanitizeRepeatExceptions(ranges).filter((r) => keyOrd(r.end) >= dateOrd(today))

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

// "Jul 1–14", "Jul 28–Aug 3", "Jul 4", "Dec 28, 2026–Jan 3, 2027". The year
// shows only when the range crosses one or isn't in `today`'s year.
export function formatExceptionRange(
  r: RepeatException,
  today: Date = new Date(),
): string {
  const s = keyToDate(r.start)
  const e = keyToDate(r.end)
  const sameYear = s.getFullYear() === e.getFullYear()
  const showYear = !sameYear || s.getFullYear() !== today.getFullYear()
  const day = (d: Date, withMonth: boolean, withYear: boolean) =>
    `${withMonth ? `${MONTHS[d.getMonth()]} ` : ''}${d.getDate()}${
      withYear ? `, ${d.getFullYear()}` : ''
    }`
  if (keyOrd(r.start) === keyOrd(r.end)) return day(s, true, showYear)
  if (sameYear && s.getMonth() === e.getMonth()) {
    return `${day(s, true, false)}–${day(e, false, showYear)}`
  }
  return `${day(s, true, !sameYear)}–${day(e, true, showYear)}`
}

// The short summary shown after the repeat label: "skips Jul 1–14",
// "skips Jul 1–14, Aug 3" — only ranges not yet over; past ones are left
// in storage but no longer mentioned. Null when nothing is upcoming.
export function formatRepeatExceptions(
  ranges: ReadonlyArray<RepeatException> | null | undefined,
  today: Date = new Date(),
): string | null {
  const upcoming = upcomingRepeatExceptions(ranges, today)
  if (upcoming.length === 0) return null
  const shown = upcoming.slice(0, 2).map((r) => formatExceptionRange(r, today))
  const more = upcoming.length > 2 ? ` +${upcoming.length - 2}` : ''
  return `skips ${shown.join(', ')}${more}`
}

// Append the summary to a repeat label ("weekly · skips Jul 1–14"). A null
// label (one-off task) stays null: exceptions only apply to repeats.
export function withRepeatExceptionsLabel(
  label: string | null,
  ranges: ReadonlyArray<RepeatException> | null | undefined,
  today: Date = new Date(),
): string | null {
  if (label === null) return null
  const skips = formatRepeatExceptions(ranges, today)
  return skips ? `${label} · ${skips}` : label
}

// Three-way merge for the edit form (mergeTaskEdits): ranges merge as a
// set — the user's list, plus ranges the server added, minus ranges the
// server removed that the user didn't touch.
export function mergeRepeatExceptions(
  base: ReadonlyArray<RepeatException>,
  edited: ReadonlyArray<RepeatException>,
  latest: ReadonlyArray<RepeatException>,
): RepeatException[] {
  const k = (r: RepeatException) => `${keyOrd(r.start)}|${keyOrd(r.end)}`
  const baseSet = new Set(base.map(k))
  const latestSet = new Set(latest.map(k))
  const out = edited.filter((r) => !(baseSet.has(k(r)) && !latestSet.has(k(r))))
  for (const r of latest) if (!baseSet.has(k(r))) out.push(r)
  return sanitizeRepeatExceptions(out)
}

// Row editing for the TaskForm's "Except" control (web and mobile). Each
// range is an editable From/To row that is part of form state from the
// moment it exists, so there is no separate "Add" step to forget.

// The range a new row starts as: today–today for the first row, else the
// single day right after the previous (last) row's end.
export function nextExceptionRow(
  rows: ReadonlyArray<RepeatException>,
  today: Date = new Date(),
): RepeatException {
  const last = rows.at(-1)
  if (!last) {
    const key = toKey(today)
    return { start: key, end: key }
  }
  const end = keyToDate(last.end)
  const key = toKey(new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1))
  return { start: key, end: key }
}

// Set one end of a row, keeping end ≥ start: a start past the end drags the
// end along; an end before the start clamps to the start.
export function setExceptionRowStart(
  row: RepeatException,
  start: string,
): RepeatException {
  return keyOrd(row.end) < keyOrd(start) ? { start, end: start } : { ...row, start }
}
export function setExceptionRowEnd(
  row: RepeatException,
  end: string,
): RepeatException {
  return { ...row, end: keyOrd(end) < keyOrd(row.start) ? row.start : end }
}
