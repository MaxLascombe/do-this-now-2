import { z } from 'zod'

import { MINUTES_IN_DAY, minutesToHours, START_OF_DAY_MINUTES } from './time'

// Per-user progress settings.
//
// Sleep is the window outside [workdayStartMin, workdayEndMin): wake time is
// `workdayStartMin`, bedtime is `workdayEndMin` (the columns keep their old
// names). The waking day between them is what pacing spreads the Daily Target
// across.
//
// Time Available (`availableMinByWeekday`) is how much of each weekday's
// waking day is free for tasks, indexed by `Date.getDay()` (0 = Sunday). The
// Daily Target splits upcoming work across days in proportion to it. Null =
// every day is all of its waking day, which is exactly the even split.
//
// horizonDays is the rolling window the target averages upcoming due work
// over.
export type UserSettings = {
  workdayStartMin: number
  workdayEndMin: number
  horizonDays: number
  availableMinByWeekday?: Array<number> | null
}

export const DEFAULT_SETTINGS: UserSettings = {
  workdayStartMin: START_OF_DAY_MINUTES,
  workdayEndMin: MINUTES_IN_DAY,
  horizonDays: 14,
  availableMinByWeekday: null,
}

export const AVAILABLE_STEP_MIN = 30

export const settingsInputSchema = z
  .object({
    workdayStartMin: z
      .number()
      .int()
      .min(0)
      .max(MINUTES_IN_DAY - 30),
    workdayEndMin: z.number().int().min(30).max(MINUTES_IN_DAY),
    horizonDays: z.number().int().min(1).max(60),
    // Optional so older clients that don't know the field can still save the
    // rest; absent leaves the stored value alone.
    availableMinByWeekday: z
      .array(z.number().int().min(0).max(MINUTES_IN_DAY))
      .length(7)
      .nullable()
      .optional(),
  })
  .refine((s) => s.workdayEndMin - s.workdayStartMin >= 30, {
    message: 'workday must be at least 30 minutes long',
  })
  .refine(
    (s) =>
      !s.availableMinByWeekday || s.availableMinByWeekday.some((m) => m > 0),
    { message: 'at least one day needs some time available' },
  )

export type SettingsInput = z.infer<typeof settingsInputSchema>

// The waking day: wake time to bedtime, in minutes.
export const wakingDayMin = (
  s: Pick<UserSettings, 'workdayStartMin' | 'workdayEndMin'>,
): number => Math.max(0, s.workdayEndMin - s.workdayStartMin)

// Time Available on a weekday (0 = Sunday), in minutes: never more than the
// waking day (a row saved before Sleep grew is clamped here, so every reader
// agrees without rewriting the stored rows). Unset = the whole waking day.
export const availableForWeekday = (
  s: UserSettings,
  weekday: number,
): number => {
  const waking = wakingDayMin(s)
  const row = s.availableMinByWeekday?.[weekday]
  if (row === undefined || row === null) return waking
  return Math.max(0, Math.min(waking, row))
}

export const availableFor = (s: UserSettings, date: Date): number =>
  availableForWeekday(s, date.getDay())

// The Settings card's rows, Monday first, with getDay() indexes.
export const AVAILABLE_ROWS: ReadonlyArray<{ weekday: number; label: string }> =
  [
    { weekday: 1, label: 'Mon' },
    { weekday: 2, label: 'Tue' },
    { weekday: 3, label: 'Wed' },
    { weekday: 4, label: 'Thu' },
    { weekday: 5, label: 'Fri' },
    { weekday: 6, label: 'Sat' },
    { weekday: 0, label: 'Sun' },
  ]

// The week's Time Available after setting one weekday to `min` (clamped to
// 0 … the waking day). Every day at its whole waking day is stored as null,
// so the rows keep following Sleep until one is changed.
export const withAvailable = (
  s: UserSettings,
  weekday: number,
  min: number,
): Array<number> | null => {
  const waking = wakingDayMin(s)
  const rows = Array.from({ length: 7 }, (_, d) =>
    d === weekday
      ? Math.max(0, Math.min(waking, min))
      : availableForWeekday(s, d),
  )
  return rows.every((m) => m === waking) ? null : rows
}

export const weeklyAvailableMin = (s: UserSettings): number =>
  Array.from({ length: 7 }, (_, d) => availableForWeekday(s, d)).reduce(
    (a, b) => a + b,
    0,
  )

// 510 → "08:30", 1440 → "24:00" (end-of-day, which HH:MM inputs can't say).
export const minutesOfDayToHHMM = (min: number): string => {
  const h = Math.floor(min / 60)
  const m = min % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

// Bedtime is stored as minutes-of-day up to 1440; midnight reads "00:00".
export const formatBedtime = (min: number): string =>
  minutesOfDayToHHMM(min % MINUTES_IN_DAY)

// "Sleep 22:30 – 07:00 · 8h30"
export const formatSleep = (
  s: Pick<UserSettings, 'workdayStartMin' | 'workdayEndMin'>,
): string =>
  `${formatBedtime(s.workdayEndMin)} – ${minutesOfDayToHHMM(s.workdayStartMin)} · ${minutesToHours(MINUTES_IN_DAY - wakingDayMin(s))}`

// "5h", "15h30 · all day", "0h"
export const formatAvailable = (min: number, waking: number): string =>
  `${minutesToHours(min)}${min >= waking ? ' · all day' : ''}`
