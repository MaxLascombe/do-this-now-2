// Pure TS types — safe to import from React Native (no Drizzle runtime).

export type RepeatOption =
  | 'No Repeat'
  | 'Daily'
  | 'Weekdays'
  | 'Weekly'
  | 'Monthly'
  | 'Yearly'
  | 'Custom'

export type RepeatUnit = 'day' | 'week' | 'month' | 'year'

export type RepeatWeekdays = [
  boolean,
  boolean,
  boolean,
  boolean,
  boolean,
  boolean,
  boolean,
]

export type SubTask = { title: string; done: boolean; snooze?: string }

// When a task may appear in the Top Tasks — nested gates, each strictly
// earlier than the next: anytime ⊃ once-counting ⊃ once-due.
export type TaskSurface = 'anytime' | 'counting' | 'due'

// Fixed: timeFrame is the target; over/under-runs carry into the next instance.
// Fluid: timeFrame is the latest estimate; on completion we update it via a
// 14-period EMA bootstrap (see shared/queries / server completion logic).
export type TimeframeType = 'fixed' | 'fluid'

export type Task = {
  id: string
  userId: string
  title: string
  emoji: string
  due: string
  dueTime: string | null
  strictDeadline: boolean
  // Off = only a Top Tasks candidate from its due date on; the top query
  // omits it while the due date is still ahead. Everything else (all-tasks
  // list, selection, progress) ignores this.
  canDoEarly: boolean
  // The Surface gate; canDoEarly is its legacy shadow (surface !== 'due').
  // Optional: cached/legacy rows predate the column — waitsForDue() derives.
  surface?: TaskSurface
  repeat: RepeatOption
  repeatInterval: number
  repeatUnit: RepeatUnit
  repeatWeekdays: RepeatWeekdays
  // Stored as decimal minutes (e.g. 30.42). UI rounds up for display.
  // When 0, `timekeeperId` must be set — the task's time is tracked by
  // another task. Otherwise `timekeeperId` is null.
  timeFrame: number
  timekeeperId: string | null
  timeframeType: TimeframeType
  // Rolling (CONTEXT.md): the next occurrence counts from the day it's
  // finished. Optional: cached/legacy rows predate the column (→ false).
  rolling?: boolean
  // "Except" ranges (CONTEXT.md): inclusive YYYY-M-D day ranges whose
  // occurrences a repeating task skips. Optional: cached/legacy rows
  // predate the column (→ none).
  repeatExceptions?: Array<{ start: string; end: string }>
  // Repeat until (CONTEXT.md): the last calendar day (YYYY-M-D, the user's
  // day like `due`) an occurrence may fall on. Null = repeats forever.
  // Optional: cached/legacy rows predate the column (→ null).
  repeatUntil?: string | null
  // What the task is for (CONTEXT.md, Goal): a Goal, Upkeep, or neither =
  // Unclassified. Never both. Optional: cached/legacy rows predate them.
  goalId?: string | null
  upkeep?: boolean
  // Per-task timer state. The current value is
  //   timerAccumulatedSeconds + (now - timerStartedAt) when running,
  //   timerAccumulatedSeconds                            when paused.
  timerStartedAt: Date | null
  timerAccumulatedSeconds: number
  // How many fluid completions have fed into timeFrame so far, capped at
  // 14. Drives the EMA bootstrap: <14 = true running average, ≥14 = EMA.
  measurementCount: number
  snooze: string | null
  // Snoozes of this occurrence; optional because older snapshots predate it.
  snoozeCount?: number
  subtasks: SubTask[]
  createdAt: Date
  updatedAt: Date
}

export type NewTask = Omit<Task, 'id' | 'createdAt' | 'updatedAt'> & {
  id?: string
  createdAt?: Date
  updatedAt?: Date
}

export type HistoryEntry = {
  id: string
  userId: string
  taskId: string | null
  taskSnapshot: Task
  // The timer value at completion, in seconds. Null on legacy rows from
  // before the timer feature — read those as `taskSnapshot.timeFrame * 60`.
  actualSeconds: number | null
  completedAt: Date
}

export type NewHistoryEntry = Omit<HistoryEntry, 'id'> & { id?: string }

export type DailyProgress = {
  userId: string
  date: string
  streakBeforeToday: number
  lives: number
}

// One settled past day as the Day Recap tells it. The verdict of day D is
// carried by the daily_progress row for D+1 (its start state); days whose
// D+1 row doesn't exist (pre-feature, unsettled) are simply absent.
export type RecapDay = {
  date: string
  won: boolean
  done: number
  livesBefore: number
  livesAfter: number
  streakBefore: number
  streakAfter: number
}

export type NewDailyProgress = DailyProgress

// Shape returned by GET /api/stats. Mirrors the lib's StatsResult — kept
// here so mobile + shared client code can type-import without depending
// on web's server tree.
export type StatsResult = {
  heatmap: Array<{ date: string; minutes: number; hit: boolean }>
  currentStreak: number
  longestStreak: number
  totalDaysHit: number
  last30Days: Array<{ date: string; minutes: number }>
  hourOfDay: number[]
  dayOfWeek: number[]
  topTasks: Array<{ title: string; emoji: string; count: number }>
  emojiFreq: Array<{ emoji: string; count: number }>
  onTimeRate: number | null
  avgLatencyDays: number | null
  totalAllTime: number
  totalThisMonth: number
  totalThisWeek: number
  totalToday: number
  snoozesAllTime: number
  snoozesThisWeek: number
  // Median snoozes per completion; null until one has been counted.
  medianSnoozesBeforeDone: number | null
  abandonedCount: number
  abandonmentRate: number | null
}
