import { z } from 'zod'

import {
  dateString,
  isAfterRepeatUntil,
  newSafeDate,
  skipRepeatExceptions,
  startOfDay,
} from './helpers'
import {
  findExceptionRange,
  mergeRepeatExceptions,
  repeatExceptionsSchema,
  sanitizeRepeatExceptions,
} from './repeat-exceptions'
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
    // "Except" ranges (CONTEXT.md). Absent = keep the stored ranges (none
    // on create). The save path clears them on one-offs — see
    // normalizeRepeatExceptions.
    repeatExceptions: repeatExceptionsSchema,
    // Repeat until (CONTEXT.md): last calendar day an occurrence may fall
    // on; null = forever. Optional so a client that predates it doesn't
    // wipe a stored value on edit — create treats absent as null, update
    // keeps the stored one. Forced null for non-repeating tasks.
    repeatUntil: ymdSchema.nullable().optional(),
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
    if (repeatUntilBeforeDue(data)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['repeatUntil'],
        message: 'Repeat until must be on or after the due date.',
      })
    }
  })

// A repeating task's until date may not precede its current due date (the
// occurrence it's on now must still exist). Ignored when not repeating —
// the save path clears it there.
export function repeatUntilBeforeDue(
  input: Pick<TaskInput, 'repeat' | 'due' | 'repeatUntil'>,
): boolean {
  return (
    input.repeat !== 'No Repeat' &&
    input.repeatUntil != null &&
    newSafeDate(input.repeatUntil).getTime() < newSafeDate(input.due).getTime()
  )
}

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
//   - Repeat until: none — a new repeating task repeats forever.
export const NEW_TASK_DEFAULTS = {
  strictDeadline: true,
  strictDeadlineWhenRepeating: false,
  surface: 'due',
  canDoEarly: false,
  timeFrame: 15,
  repeatUntil: null,
  repeatExceptions: [] as Array<{ start: string; end: string }>,
} as const satisfies Pick<
  TaskInput,
  | 'strictDeadline'
  | 'surface'
  | 'canDoEarly'
  | 'timeFrame'
  | 'repeatUntil'
  | 'repeatExceptions'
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
  if (b.repeatUntil === undefined) {
    out.repeatUntil = NEW_TASK_DEFAULTS.repeatUntil
  }
  if (b.repeatExceptions === undefined) {
    out.repeatExceptions = [...NEW_TASK_DEFAULTS.repeatExceptions]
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
    repeatExceptions: task.repeatExceptions ?? [],
    repeatUntil: task.repeatUntil ?? null,
    subtasks: task.subtasks,
    tags: task.tags,
  }
}

// The row menu's "Due today": same task, due date moved to `now`'s day.
// An until date the move jumps past is dropped, or the save would fail
// validation — moving the task to today is the user's newer intent.
export function dueTodayInput(task: Task, now: Date = new Date()): TaskInput {
  const moved = { ...taskToInput(task), due: dateString(now) }
  return repeatUntilBeforeDue(moved) ? { ...moved, repeatUntil: null } : moved
}

export function isDueToday(task: Pick<Task, 'due'>, now: Date = new Date()) {
  return newSafeDate(task.due).getTime() === startOfDay(now).getTime()
}

// ADR-0008: one-off tasks don't choose Fluid/Fixed — they're stored fluid,
// except a Keeper, which must stay fixed for its children. Rolling only
// applies to fluid, repeating tasks with a time frame of their own (never a
// Child); anywhere else it's forced off so a stale flag can never act.
// Repeat until only means something on a repeating task: "No Repeat"
// clears it (left alone when absent, so update can keep the stored value).
export function normalizeRepeatMode<
  T extends Pick<
    TaskInput,
    'repeat' | 'timeFrame' | 'timeframeType' | 'rolling' | 'repeatUntil'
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
  const repeatUntil = repeating ? input.repeatUntil : null
  return { ...input, timeframeType, rolling, repeatUntil }
}

// "Except" ranges on save (CONTEXT.md): one-offs carry none; repeats store
// a tidy list. If the current due date sits inside a range, it moves
// forward now — to the first occurrence after the range (anchored) or the
// first rule-valid day after it (Rolling) — so a vacation never starts
// with an occurrence nagging from Top Tasks. Run after normalizeRepeatMode
// so `rolling` is already final.
export function normalizeRepeatExceptions<
  T extends Pick<
    TaskInput,
    | 'due'
    | 'repeat'
    | 'repeatInterval'
    | 'repeatUnit'
    | 'repeatWeekdays'
    | 'rolling'
    | 'repeatUntil'
    | 'repeatExceptions'
  >,
>(input: T): T {
  if (input.repeat === 'No Repeat') return { ...input, repeatExceptions: [] }
  const repeatExceptions = sanitizeRepeatExceptions(input.repeatExceptions)
  const due = newSafeDate(input.due)
  if (!findExceptionRange(due, repeatExceptions)) {
    return { ...input, repeatExceptions }
  }
  const moved = skipRepeatExceptions(
    { ...input, repeatExceptions } as unknown as Task,
    due,
  )
  // Repeat until: if the first occurrence after the range would fall past
  // the until date, the current one is the series' last. A save can't end
  // the series (only completing does), so the due date stays where it is.
  if (!moved || isAfterRepeatUntil(input, moved)) {
    return { ...input, repeatExceptions }
  }
  return { ...input, repeatExceptions, due: dateString(moved) }
}

// ----------------------------------------------------------------------
// Edit-form merge
// ----------------------------------------------------------------------
//
// The edit form starts from a snapshot of the task (`base`). By the time
// the user saves, the server may hold a newer version (`latest`), edited
// on another device, by the MCP connector, or by a timer that checked off
// a subtask. A plain save would write the snapshot's stale values over
// those changes. This three-way merge keeps every field the user changed
// in the form (`edited`) and takes the server's value for every field
// they left alone.
//
// Fields that only make sense together (the repeat rule, the time frame
// and its keeper, the due-date gate) move as one group, so the result
// never mixes half of the user's choice with half of the server's and
// trips the schema's cross-field rules. Subtasks and tags merge item by
// item when both sides changed them.

// Deep equality that treats null and undefined (and absent keys) alike:
// the DB hands back `snooze: null` where the form schema says undefined.
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  if (a == null || b == null) return a == null && b == null
  if (typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const bb = b as unknown[]
    return a.length === bb.length && a.every((v, i) => same(v, bb[i]))
  }
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)])
  for (const k of keys) if (!same(ao[k], bo[k])) return false
  return true
}

const sameDue = (a: string, b: string) =>
  a === b || newSafeDate(a).getTime() === newSafeDate(b).getTime()

type MergeGroup = {
  keys: ReadonlyArray<keyof TaskInput>
  equal?: (a: TaskInput, b: TaskInput) => boolean
}

const REPEAT_RULE_KEYS = [
  'repeat',
  'repeatInterval',
  'repeatUnit',
  'repeatWeekdays',
  'rolling',
] as const

const MERGE_GROUPS: ReadonlyArray<MergeGroup> = [
  { keys: ['title'] },
  { keys: ['emoji'] },
  { keys: ['due'], equal: (a, b) => sameDue(a.due, b.due) },
  { keys: ['dueTime'] },
  { keys: ['strictDeadline'] },
  // One switch in the form ("waits until due") writes both fields.
  {
    keys: ['canDoEarly', 'surface'],
    equal: (a, b) =>
      initialWaitsForDue(a.surface, a.canDoEarly) ===
      initialWaitsForDue(b.surface, b.canDoEarly),
  },
  {
    keys: [...REPEAT_RULE_KEYS, 'repeatUntil'],
    // `same` treats null and absent alike; dates compare by calendar day.
    equal: (a, b) =>
      REPEAT_RULE_KEYS.every((k) => same(a[k], b[k])) &&
      (a.repeatUntil == null || b.repeatUntil == null
        ? a.repeatUntil == null && b.repeatUntil == null
        : sameDue(a.repeatUntil, b.repeatUntil)),
  },
  { keys: ['timeFrame', 'timekeeperId', 'timeframeType'] },
  // Merged as a set below when both sides changed them; listed here so
  // sameTaskInput sees them.
  { keys: ['repeatExceptions'] },
]

const groupEqual = (g: MergeGroup, a: TaskInput, b: TaskInput) =>
  g.equal ? g.equal(a, b) : g.keys.every((k) => same(a[k], b[k]))

const firstByTitle = (list: SubTask[], title: string) =>
  list.find((s) => s.title === title)

// Both sides changed the subtasks. Keep the user's list (order, titles,
// additions, removals, ticks) and fold in what the server changed on the
// items the user didn't touch: a done/snooze flip, a removal, an addition.
// Subtasks have no ids, so items match by title.
function mergeSubtasks(
  base: SubTask[],
  edited: SubTask[],
  latest: SubTask[],
): SubTask[] {
  const out: SubTask[] = []
  for (const mine of edited) {
    const was = firstByTitle(base, mine.title)
    const now = firstByTitle(latest, mine.title)
    if (!was) {
      out.push(mine) // the user added it
    } else if (!now) {
      // The server removed it; keep it only if the user changed it.
      if (!same(mine, was)) out.push(mine)
    } else {
      out.push(same(mine, was) ? now : mine)
    }
  }
  for (const theirs of latest) {
    const known =
      firstByTitle(base, theirs.title) || firstByTitle(edited, theirs.title)
    if (!known) out.push(theirs) // the server added it
  }
  return out
}

// Both sides changed the tags: the user's set, plus the server's
// additions, minus the server's removals (case-insensitive, like the
// schema's dedupe).
function mergeTags(base: string[], edited: string[], latest: string[]) {
  const lower = (arr: string[]) => new Set(arr.map((t) => t.toLowerCase()))
  const baseSet = lower(base)
  const latestSet = lower(latest)
  const out = edited.filter(
    (t) => !(baseSet.has(t.toLowerCase()) && !latestSet.has(t.toLowerCase())),
  )
  const outSet = lower(out)
  for (const t of latest) {
    const k = t.toLowerCase()
    if (!baseSet.has(k) && !outSet.has(k)) {
      out.push(t)
      outSet.add(k)
    }
  }
  return out
}

export function mergeTaskEdits(
  base: TaskInput,
  edited: TaskInput,
  latest: TaskInput,
): TaskInput {
  const out: TaskInput = { ...edited }
  const put = <K extends keyof TaskInput>(k: K, from: TaskInput) => {
    out[k] = from[k]
  }
  for (const g of MERGE_GROUPS) {
    const userChanged = !groupEqual(g, edited, base)
    if (!userChanged) for (const k of g.keys) put(k, latest)
  }

  const exMine = !same(edited.repeatExceptions, base.repeatExceptions)
  const exTheirs = !same(latest.repeatExceptions, base.repeatExceptions)
  if (exMine && exTheirs)
    out.repeatExceptions = mergeRepeatExceptions(
      base.repeatExceptions ?? [],
      edited.repeatExceptions ?? [],
      latest.repeatExceptions ?? [],
    )

  const subsMine = !same(edited.subtasks, base.subtasks)
  const subsTheirs = !same(latest.subtasks, base.subtasks)
  if (!subsMine) out.subtasks = latest.subtasks
  else if (subsTheirs)
    out.subtasks = mergeSubtasks(base.subtasks, edited.subtasks, latest.subtasks)

  const tagsMine = !same(edited.tags, base.tags)
  const tagsTheirs = !same(latest.tags, base.tags)
  if (!tagsMine) out.tags = latest.tags
  else if (tagsTheirs) out.tags = mergeTags(base.tags, edited.tags, latest.tags)

  return out
}

// True when two tasks would fill the edit form identically. Timer and
// bookkeeping fields (timerStartedAt, snooze, updatedAt, ...) don't count.
export function sameTaskInput(a: Task, b: Task): boolean {
  const ai = taskToInput(a)
  const bi = taskToInput(b)
  return (
    MERGE_GROUPS.every((g) => groupEqual(g, ai, bi)) &&
    same(ai.subtasks, bi.subtasks) &&
    same(ai.tags, bi.tags)
  )
}
