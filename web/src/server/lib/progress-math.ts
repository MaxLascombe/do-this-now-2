import {
  dateString,
  newSafeDate,
  projectNextOccurrence,
  repeatFrequencyDays,
} from '@dtn/shared/helpers'
import {  availableFor } from '@dtn/shared/settings'
import type {UserSettings} from '@dtn/shared/settings';
import type { Task } from '@dtn/shared/schema'
import type { ProgressTimer } from '@dtn/shared/progress-display'
import type { RecapDay } from '@dtn/shared/types'

// Pure scheduling/target math behind the progress bar. Kept free of any DB or
// request access so it can be unit-tested; progress.ts loads the inputs and
// persists the rollover around computeProgress().

// Buffer added to the recurring steady-state when capping the target, so the
// target always sits above steady-state and backlog keeps draining.
const TODO_BUFFER_MIN = 60

// Lazy settlement walks at most this many absent days; a longer gap means the
// chain is dead regardless (a bank that survives 400 unattended targets does
// not happen) and gets seeded to zero instead of walked.
export const MAX_SETTLE_DAYS = 400

export type ProgressTodayResult = {
  done: number
  lives: number
  todo: number
  streak: number
  streakIsActive: boolean
  bestStreak: number
  theoreticalMinimum: number
  daysUntilAllDone: number
  minutesToReduceTomorrowDays: number
  // Tomorrow's Daily Target from today's state, for the Morning Brief:
  // with Time Available per weekday, tomorrow can ask for more or less.
  tomorrowTodo: number
  workdayStartMin: number
  workdayEndMin: number
  horizonDays: number
  timers: Array<ProgressTimer>
}

export type ProgressInputs = {
  completedTodayMin: number
  streakBeforeToday: number
  lives: number
  bestStreakBefore: number
  allTasks: Array<Task>
  settings: UserSettings
}

export type ProgressComputation = {
  result: ProgressTodayResult
  rolloverLives: number | null // not null = day won, persist for tomorrow
  rolloverStreak: number
}

// Today's share of the next `days` days' Time Available (CONTEXT.md, Daily
// Target), as `x * today / total`: the target hands each day the window's
// work in proportion to the time it has. Kept as a ratio of integers so
// equal days give exactly the plain average (x / days), bit for bit. A day
// with no time gets none.
export function shareOf(
  x: number,
  today: Date,
  days: number,
  available: (d: Date) => number,
): number {
  const todayAvail = available(today)
  if (todayAvail <= 0) return 0
  let sum = 0
  for (let i = 0; i < days; i++) {
    sum += available(
      new Date(today.getFullYear(), today.getMonth(), today.getDate() + i),
    )
  }
  return (x * todayAvail) / sum
}

// Every day the same → the plain average over the window.
const EVEN = () => 1

function calculateTodoForDays(
  today: Date,
  days: number,
  allTasks: Array<Task>,
  done: number,
  available: (d: Date) => number = EVEN,
) {
  const endDate = new Date(today)
  endDate.setDate(endDate.getDate() + days)

  let totalTimeInPeriod = 0
  let theoreticalMinimum = 0

  for (const task of allTasks) {
    const time = task.timeFrame
    let due: Date | undefined = newSafeDate(task.due)

    if (task.repeat !== 'No Repeat') {
      theoreticalMinimum += time / repeatFrequencyDays(task)
    }

    while (due !== undefined && due <= endDate) {
      totalTimeInPeriod += time
      if (task.repeat === 'No Repeat') break
      due = projectNextOccurrence(task, due, today)
    }
  }

  const todo = Math.ceil(
    shareOf(totalTimeInPeriod + done, today, days, available),
  )
  return { todo, theoreticalMinimum: Math.ceil(theoreticalMinimum) }
}

// The Daily Target for one day: due work over the horizon, split across the
// days in proportion to each day's Time Available (with every day the same,
// the plain average), capped so it never exceeds the day's Time Available
// unless recurring load alone demands more (then today's share of the
// steady-state + buffer, so backlog still drains). The steady-state is scaled
// by the same share — unscaled, it would override every short day.
export function computeDayTarget(
  day: Date,
  allTasks: Array<Task>,
  done: number,
  settings: UserSettings,
) {
  const available = (d: Date) => availableFor(settings, d)
  const { todo, theoreticalMinimum } = calculateTodoForDays(
    day,
    settings.horizonDays,
    allTasks,
    done,
    available,
  )
  const dayAvail = available(day)
  const floor = shareOf(
    theoreticalMinimum * settings.horizonDays,
    day,
    settings.horizonDays,
    available,
  )
  const cappedTodo = Math.min(
    todo,
    Math.max(Math.ceil(floor) + TODO_BUFFER_MIN, dayAvail),
  )
  return { cappedTodo, theoreticalMinimum }
}

function findMinimumDaysNeeded(
  today: Date,
  allTasks: Array<Task>,
  done: number,
  cappedTodo: number,
  horizonDays: number,
  available: (d: Date) => number = EVEN,
): number {
  let days = horizonDays
  let { todo } = calculateTodoForDays(today, days, allTasks, done, available)
  if (todo <= cappedTodo) return horizonDays

  while (todo > cappedTodo) {
    days *= 2
    todo = calculateTodoForDays(today, days, allTasks, done, available).todo
  }

  let lo = days / 2
  let hi = days
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    todo = calculateTodoForDays(today, mid, allTasks, done, available).todo
    if (todo <= cappedTodo) hi = mid
    else lo = mid
  }
  return hi
}

export function findMinutesOnTargetDay(
  today: Date,
  allTasks: Array<Task>,
  daysUntilAllDone: number,
): number {
  const target = new Date(today)
  target.setDate(target.getDate() + daysUntilAllDone + 1)
  const targetMs = target.getTime()
  let minutes = 0

  for (const task of allTasks) {
    // Walk real occurrences via projectNextOccurrence — calendar-pattern matching
    // ignored repeatInterval (every-2-weeks counted weekly) and month-length.
    let due: Date | undefined = newSafeDate(task.due)
    while (due !== undefined && due.getTime() < targetMs) {
      if (task.repeat === 'No Repeat') {
        due = undefined
        break
      }
      due = projectNextOccurrence(task, due, today)
    }
    if (due !== undefined && due.getTime() === targetMs)
      minutes += task.timeFrame
  }

  return minutes
}

export type DayStart = { streakBeforeToday: number; lives: number }
export type DayOutcome = { done: number; todo: number }

// The Day Recap's raw material: for each of the last `maxDays` days before
// today, the verdict encoded by its NEXT day's daily_progress row (win
// rollovers always carry streakBeforeToday >= 1; settlement writes {0,0} on
// losses). Days without a next-day row (pre-feature, unsettled) are skipped.
export function buildRecap(
  today: Date,
  rows: Array<{ date: string; streakBeforeToday: number; lives: number }>,
  doneByDay: Map<string, number>,
  maxDays: number,
): Array<RecapDay> {
  const byKey = new Map(rows.map((r) => [r.date, r]))
  const out: Array<RecapDay> = []
  for (let i = 1; i <= maxDays; i++) {
    const day = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - i,
    )
    const dayKey = dateString(day)
    const nextKey = dateString(
      new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1),
    )
    const next = byKey.get(nextKey)
    if (!next) continue
    const before = byKey.get(dayKey)
    out.push({
      date: dayKey,
      won: next.streakBeforeToday > 0,
      done: doneByDay.get(dayKey) ?? 0,
      livesBefore: before?.lives ?? 0,
      livesAfter: next.lives,
      streakBefore: before?.streakBeforeToday ?? 0,
      streakAfter: next.streakBeforeToday,
    })
  }
  return out
}

// Settle a run of past days oldest-first: each day's verdict produces the
// NEXT day's start state. A win banks the surplus and extends the streak; a
// loss zeroes both (the bank was played covering the shortfall and still came
// up short — full wipe by design).
export function settleChain(
  start: DayStart,
  days: Array<DayOutcome>,
): Array<DayStart> {
  const rows: Array<DayStart> = []
  let cur = start
  for (const day of days) {
    const hit = day.done + cur.lives >= day.todo
    cur = hit
      ? {
          streakBeforeToday: cur.streakBeforeToday + 1,
          lives: day.done + cur.lives - day.todo,
        }
      : { streakBeforeToday: 0, lives: 0 }
    rows.push(cur)
  }
  return rows
}

// Task rows are unfinished work (completion deletes or resets them; carryover was never credited).
export function collectTimers(allTasks: Array<Task>): Array<ProgressTimer> {
  const timers: Array<ProgressTimer> = []
  for (const t of allTasks) {
    const startedAtMs = t.timerStartedAt ? t.timerStartedAt.getTime() : null
    if (t.timerAccumulatedSeconds <= 0 && startedAtMs === null) continue
    timers.push({
      taskId: t.id,
      seconds: t.timerAccumulatedSeconds,
      startedAtMs,
    })
  }
  return timers
}

export function computeProgress(
  today: Date,
  inputs: ProgressInputs,
): ProgressComputation {
  const {
    completedTodayMin: done,
    streakBeforeToday,
    lives,
    bestStreakBefore,
    allTasks,
    settings,
  } = inputs

  const { cappedTodo, theoreticalMinimum } = computeDayTarget(
    today,
    allTasks,
    done,
    settings,
  )
  const daysUntilAllDone = findMinimumDaysNeeded(
    today,
    allTasks,
    done,
    cappedTodo,
    settings.horizonDays,
    (d) => availableFor(settings, d),
  )
  const minutesOnTargetDay = findMinutesOnTargetDay(
    today,
    allTasks,
    daysUntilAllDone,
  )

  const hitTarget = done + lives >= cappedTodo
  const streak = hitTarget ? streakBeforeToday + 1 : streakBeforeToday
  const rolloverLives = hitTarget ? done + lives - cappedTodo : null

  return {
    result: {
      done,
      lives,
      todo: cappedTodo,
      streak,
      streakIsActive: hitTarget,
      bestStreak: Math.max(bestStreakBefore, streak),
      theoreticalMinimum,
      daysUntilAllDone,
      minutesToReduceTomorrowDays: minutesOnTargetDay,
      tomorrowTodo: computeDayTarget(
        new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1),
        allTasks,
        0,
        settings,
      ).cappedTodo,
      workdayStartMin: settings.workdayStartMin,
      workdayEndMin: settings.workdayEndMin,
      horizonDays: settings.horizonDays,
      timers: collectTimers(allTasks),
    },
    rolloverLives,
    rolloverStreak: streak,
  }
}
