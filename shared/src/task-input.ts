import { z } from 'zod'

import { dateString, newSafeDate, startOfDay } from './helpers'
import type { Task } from './types'

export const subTaskSchema = z.object({
  title: z.string(),
  done: z.boolean(),
  // Accept null from the DB (jsonb column) and normalize to undefined.
  snooze: z.preprocess(
    (v) => (v === null ? undefined : v),
    z.string().optional(),
  ),
})

export const repeatWeekdaysSchema = z.tuple([
  z.boolean(),
  z.boolean(),
  z.boolean(),
  z.boolean(),
  z.boolean(),
  z.boolean(),
  z.boolean(),
])

export const repeatOptionSchema = z.enum([
  'No Repeat',
  'Daily',
  'Weekdays',
  'Weekly',
  'Monthly',
  'Yearly',
  'Custom',
])

export const repeatUnitSchema = z.enum(['day', 'week', 'month', 'year'])

export const timeframeTypeSchema = z.enum(['fixed', 'fluid'])

// Date is stored / transmitted as YYYY-M-D (no zero padding). Reject any
// other string — in particular the legacy 'No Due Date' sentinel which the
// app no longer supports. The parsed year/month/day must form a real date.
// Exported so REST routes can validate `:date` path params with the same rule.
export const ymdSchema = z
  .string()
  .refine(
    (s) => {
      // All-digit parts only — parseInt() alone accepts '2026-5-1x', ' 5', '+5', '5.9'.
      if (!/^\d+-\d+-\d+$/.test(s)) return false
      const [y, m, d] = s.split('-').map((p) => parseInt(p))
      if (y < 1970 || y > 9999) return false
      if (m < 1 || m > 12) return false
      if (d < 1 || d > 31) return false
      // Reject impossible calendar dates (Feb 30, Apr 31) via round-trip.
      const dt = new Date(y, m - 1, d)
      return (
        dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
      )
    },
    { message: 'Date must be a valid YYYY-M-D string' },
  )

const dueDateSchema = ymdSchema

// 24-hour HH:MM (00:00–23:59). Stored as text so it round-trips with
// HTML <input type="time"> verbatim. Null = no specific time set.
export const dueTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM (24h)')
  .nullable()

export const taskInputSchema = z
  .object({
    title: z.string().min(1, 'Title is required'),
    // Single emoji — allow up to 16 chars to accommodate ZWJ sequences and
    // skin-tone modifiers. The form picks from 5 Claude-suggested options.
    emoji: z.string().min(1, 'Emoji is required').max(16),
    due: dueDateSchema,
    dueTime: dueTimeSchema,
    strictDeadline: z.boolean(),
    canDoEarly: z.boolean().default(true),
    // The Surface gate; optional for older clients — absent, it derives
    // from canDoEarly (false → 'due').
    surface: z.enum(['anytime', 'counting', 'due']).optional(),
    repeat: repeatOptionSchema,
    repeatInterval: z.number().int().positive(),
    repeatUnit: repeatUnitSchema,
    repeatWeekdays: repeatWeekdaysSchema,
    // Decimal minutes. 0 means "tracked under a timekeeper" — superRefine
    // below requires `timekeeperId` to be set in that case.
    timeFrame: z.number().nonnegative(),
    timekeeperId: z.string().uuid().nullable().default(null),
    timeframeType: timeframeTypeSchema.default('fluid'),
    // Rolling (CONTEXT.md). Absent from older clients → false. The save
    // path forces it false where it can't apply — see normalizeRepeatMode.
    rolling: z.boolean().default(false),
    subtasks: z.array(subTaskSchema),
    // User labels; trim, drop blanks, dedupe (case-insensitive), cap.
    tags: z
      .array(z.string().max(30))
      .max(20)
      .default([])
      .transform((arr) => {
        const out: string[] = []
        const seen = new Set<string>()
        for (const raw of arr) {
          const t = raw.trim()
          const key = t.toLowerCase()
          if (t && !seen.has(key)) {
            seen.add(key)
            out.push(t)
          }
        }
        return out
      }),
  })
  .superRefine((data, ctx) => {
    // XOR: either you provide a positive timeFrame OR you nominate a
    // timekeeper that does. The CHECK constraint on the table enforces
    // the same shape at the DB level.
    if (data.timeFrame === 0 && data.timekeeperId === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['timekeeperId'],
        message:
          'Tasks with no time frame must be tracked under another task.',
      })
    }
    if (data.timeFrame > 0 && data.timekeeperId !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['timekeeperId'],
        message:
          'Remove the timekeeper, or set the time frame back to 0.',
      })
    }
  })

// Defaults for a NEW task, the one source every create path reads (web and
// mobile forms, POST /api/tasks, the MCP create_task tool), so they all
// agree. Existing rows are untouched: edits always send the stored values,
// and the DB column defaults stay as they were. They're only a fallback no
// create path uses.
//   - Strict deadline: on for one-off tasks, off for repeating ones. A
//     repeat is usually a habit, and if every task were strict the strict
//     ranking flag would stop telling due tasks apart.
//   - Once due ("wait until due"): on. A due date is always required (see
//     `due` above) and a new task is due today unless the user picks
//     another day, so it can never hide a task for good.
//   - Time frame: 15 minutes, so a new task isn't born "tracked under
//     another task" (0) and blocked until the user changes it.
export const NEW_TASK_DEFAULTS = {
  strictDeadline: true,
  strictDeadlineWhenRepeating: false,
  surface: 'due',
  canDoEarly: false,
  timeFrame: 15,
} as const satisfies Pick<
  TaskInput,
  'strictDeadline' | 'surface' | 'canDoEarly' | 'timeFrame'
> & { strictDeadlineWhenRepeating: boolean }

// A new task's strict default for its repeat rule (absent = one-off).
export function defaultStrictDeadline(repeat: unknown): boolean {
  return repeat !== undefined && repeat !== 'No Repeat'
    ? NEW_TASK_DEFAULTS.strictDeadlineWhenRepeating
    : NEW_TASK_DEFAULTS.strictDeadline
}

// The form's starting "Waits until due?" value: the stored encoding when
// editing, the new-task default when neither field was given.
export function initialWaitsForDue(
  surface: TaskInput['surface'] | undefined,
  canDoEarly: boolean | undefined,
): boolean {
  if (surface === undefined && canDoEarly === undefined) {
    return NEW_TASK_DEFAULTS.surface === 'due'
  }
  return surface === 'due' || canDoEarly === false
}

// Fill the new-task defaults into a raw create body before parsing, only
// for fields the caller left out. A caller that sent only the legacy
// canDoEarly keeps its meaning (the server derives surface from it).
export function withNewTaskDefaults<T>(body: T): T {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return body
  }
  const b = body as Record<string, unknown>
  const out: Record<string, unknown> = { ...b }
  if (b.strictDeadline === undefined) {
    out.strictDeadline = defaultStrictDeadline(b.repeat)
  }
  // A Child (timekeeperId set) tracks under its Keeper with timeFrame 0;
  // only a task with no keeper gets a time frame of its own by default.
  if (
    b.timeFrame === undefined &&
    (b.timekeeperId === undefined || b.timekeeperId === null)
  ) {
    out.timeFrame = NEW_TASK_DEFAULTS.timeFrame
  }
  if (b.surface === undefined && b.canDoEarly === undefined) {
    out.surface = NEW_TASK_DEFAULTS.surface
    out.canDoEarly = NEW_TASK_DEFAULTS.canDoEarly
  }
  return out as T
}

export type TaskInput = z.infer<typeof taskInputSchema>
export type RepeatOption = z.infer<typeof repeatOptionSchema>
export type RepeatUnit = z.infer<typeof repeatUnitSchema>
export type RepeatWeekdays = z.infer<typeof repeatWeekdaysSchema>
export type SubTask = z.infer<typeof subTaskSchema>
export type TimeframeType = z.infer<typeof timeframeTypeSchema>

// Project a stored Task back to a TaskInput so callers can update one field
// without losing the rest. Strips server-managed fields (id, userId, snooze,
// timestamps).
export function taskToInput(task: Task): TaskInput {
  return {
    title: task.title,
    emoji: task.emoji,
    due: task.due,
    dueTime: task.dueTime,
    strictDeadline: task.strictDeadline,
    canDoEarly: task.canDoEarly,
    surface:
      task.surface === 'due' || task.canDoEarly === false ? 'due' : 'counting',
    repeat: task.repeat,
    repeatInterval: task.repeatInterval,
    repeatUnit: task.repeatUnit,
    repeatWeekdays: task.repeatWeekdays,
    timeFrame: task.timeFrame,
    timekeeperId: task.timekeeperId,
    timeframeType: task.timeframeType,
    rolling: task.rolling ?? false,
    subtasks: task.subtasks,
    tags: task.tags,
  }
}

// The row menu's "Due today": same task, due date moved to `now`'s day.
export function dueTodayInput(task: Task, now: Date = new Date()): TaskInput {
  return { ...taskToInput(task), due: dateString(now) }
}

export function isDueToday(task: Pick<Task, 'due'>, now: Date = new Date()) {
  return newSafeDate(task.due).getTime() === startOfDay(now).getTime()
}

// ADR-0008: one-off tasks don't choose Fluid/Fixed — they're stored fluid,
// except a Keeper, which must stay fixed for its children. Rolling only
// applies to fluid, repeating tasks with a time frame of their own (never a
// Child); anywhere else it's forced off so a stale flag can never act.
export function normalizeRepeatMode<
  T extends Pick<
    TaskInput,
    'repeat' | 'timeFrame' | 'timeframeType' | 'rolling'
  >,
>(input: T, opts: { isKeeper: boolean }): T {
  const repeating = input.repeat !== 'No Repeat'
  const timeframeType =
    !repeating && !opts.isKeeper ? 'fluid' : input.timeframeType
  const rolling =
    input.rolling === true &&
    repeating &&
    timeframeType === 'fluid' &&
    input.timeFrame > 0
  return { ...input, timeframeType, rolling }
}
