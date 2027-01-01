import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { getUserToday } from '@dtn/shared/helpers'
import { goalNameSchema, linkOf } from '@dtn/shared/goals'
import { historyRowTime, historySpentMinutes } from '@dtn/shared/history-time'
import {
  repeatOptionSchema,
  repeatUnitSchema,
  taskInputSchema,
  taskToInput,
  withNewTaskDefaults,
} from '@dtn/shared/task-input'
import { isSnoozed, waitsForDue } from '@dtn/shared/task-sorting'
import { isStuck } from '@dtn/shared/stuck'
import { DAY_MS } from '@dtn/shared/time'
import {
  NEAR_ZERO_SECONDS,
  SNOOZE_LOG_START,
} from '../lib/time-breakdown-aggregate'
import { resolveTimeZone, tzOffsetMinFor, zonedDayStart } from './time-zone'
import type { CallToolResult } from '@modelcontextprotocol/server'
import type {
  BreakdownPeriod,
  TimeBreakdown,
} from '../lib/time-breakdown-aggregate'
import type { TaskLinkInput } from '../lib/goals'
import type { Goal, GoalUpdate, TaskLink } from '@dtn/shared/goals'
import type { TaskInput } from '@dtn/shared/task-input'
import type { HistoryEntry, Task } from '@dtn/shared/types'

// The server-lib entry points the tools call; injected so tests can run without a database.
export type McpDeps = {
  listTasks: (userId: string) => Promise<Array<Task>>
  listTopTasks: (userId: string, tz: number) => Promise<Array<Task>>
  getTask: (userId: string, id: string) => Promise<Task | null>
  createTask: (userId: string, input: TaskInput) => Promise<Task>
  updateTask: (
    userId: string,
    id: string,
    input: TaskInput,
  ) => Promise<Task | null>
  completeTask: (
    userId: string,
    id: string,
    tz: number,
  ) => Promise<{ advanced: boolean; historyId: string | null }>
  snoozeTask: (
    userId: string,
    id: string,
    allSubtasks: boolean,
  ) => Promise<{ scope: 'subtask' | 'task' }>
  unsnoozeTask: (userId: string, id: string) => Promise<Task>
  getSelection: (userId: string) => Promise<{ selectedTaskId: string | null }>
  getStats: (userId: string, tz: number) => Promise<unknown>
  getSnoozeBaseline: (
    userId: string,
  ) => Promise<{ typicalSnoozes: number | null }>
  getHistory: (
    userId: string,
    date: string,
    tz: number,
  ) => Promise<Array<HistoryEntry>>
  getTimeBreakdown: (
    userId: string,
    period: BreakdownPeriod,
    limit: number,
  ) => Promise<TimeBreakdown>
  getProgressToday: (userId: string, tz: number) => Promise<unknown>
  listGoals: (userId: string) => Promise<Array<Goal>>
  createGoal: (userId: string, name: string) => Promise<Goal>
  updateGoal: (userId: string, id: string, patch: GoalUpdate) => Promise<Goal>
  setTaskLinks: (
    userId: string,
    links: ReadonlyArray<TaskLinkInput>,
  ) => Promise<{
    live: Array<string>
    finished: Array<string>
    notFound: Array<string>
  }>
  isNotFound: (e: unknown) => boolean
  // A goal that doesn't exist, or a name already taken.
  isGoalError: (e: unknown) => boolean
}

export const SERVER_INFO = { name: 'do-this-now', version: '1.0.0' }

const INSTRUCTIONS =
  'Do This Now is a personal task manager that ranks tasks by urgency so the user always knows what to do next. ' +
  'Use what_to_do_now for "what should I do?", and list_tasks to find a task id before acting on it. ' +
  'Goals say what the time is for: each task links to one goal, or is "upkeep" (necessary, but not goal work), or is "unclassified" (nobody has decided yet). ' +
  'When tasks are unclassified, propose a link for each and save with set_task_goals only what the user approves. ' +
  'Dates are YYYY-MM-DD. Pass timeZone (an IANA name such as "Europe/Paris") when you know where the user is, so "today" matches their day.'

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}
const write = (idempotent: boolean) => ({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: idempotent,
  openWorldHint: false,
})

const timeZoneField = z
  .string()
  .optional()
  .describe(
    'IANA time zone of the user, e.g. "America/New_York". Decides which day counts as today. Defaults to the server setting, else UTC.',
  )
const idField = z.string().uuid().describe('The task id (a UUID).')

// Accepts YYYY-MM-DD or YYYY-M-D; the app stores unpadded YYYY-M-D.
const dateField = z
  .string()
  .regex(/^\d{4}-\d{1,2}-\d{1,2}$/, 'Use YYYY-MM-DD')
  .transform((s) =>
    s
      .split('-')
      .map((p, i) => (i === 0 ? p : String(parseInt(p, 10))))
      .join('-'),
  )

// A task's link as the tools read and write it: one value, so a task can't be
// given two.
const goalField = z
  .union([z.enum(['upkeep', 'unclassified']), z.string().uuid()])
  .describe(
    'What the task is for: a goal id from list_goals, "upkeep" (necessary, but not work on any goal), or "unclassified" (not decided).',
  )
const toLink = (goal: z.infer<typeof goalField>): TaskLink => ({
  goalId: goal === 'upkeep' || goal === 'unclassified' ? null : goal,
  upkeep: goal === 'upkeep',
})
const goalOf = (task: Task): string => {
  const link = linkOf(task)
  return link.upkeep ? 'upkeep' : (link.goalId ?? 'unclassified')
}

const waitsUntilDueField = z.boolean()

// waitsUntilDue → the Surface gate and its legacy canDoEarly shadow.
// Absent → no fields, so create fills the new-task default and update
// keeps the stored value.
const surfaceFields = (waitsUntilDue: boolean | undefined) =>
  waitsUntilDue === undefined
    ? {}
    : {
        surface: waitsUntilDue ? ('due' as const) : ('counting' as const),
        canDoEarly: !waitsUntilDue,
      }

const weekdaysField = z
  .array(z.boolean())
  .length(7)
  .describe(
    'For repeat "Custom" with repeatUnit "week": which weekdays, Sunday first (7 booleans).',
  )

// "Except" ranges (CONTEXT.md): inclusive day ranges a repeat skips.
const repeatExceptionsField = z
  .array(
    z.object({
      start: dateField.describe('First skipped day, YYYY-MM-DD.'),
      end: dateField.describe(
        'Last skipped day, YYYY-MM-DD, inclusive. Same as start for one day.',
      ),
    }),
  )
  .max(50)

const subtasksField = z
  .array(z.object({ title: z.string().min(1), done: z.boolean().optional() }))
  .describe('Checklist steps, in order.')

export function padDate(ymd: string): string {
  const [y, m, d] = ymd.split('-')
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
}

// YYYY-M-D → its parts, or null for a day that doesn't exist (Feb 30).
function parseDay(ymd: string) {
  const [year, month, day] = ymd.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  const real =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  return real ? { year, month, day, utcMs: date.getTime() } : null
}

const shiftDay = (utcMs: number, days: number) =>
  new Date(utcMs + days * DAY_MS).toISOString().slice(0, 10)

export function summarizeTask(task: Task) {
  return {
    id: task.id,
    title: task.title,
    emoji: task.emoji,
    due: padDate(task.due),
    dueTime: task.dueTime,
    strictDeadline: task.strictDeadline,
    repeat: task.repeat,
    timeFrameMinutes: Math.ceil(task.timeFrame),
    goal: goalOf(task),
    snoozed: isSnoozed(task),
    subtasks: task.subtasks.map((s) => ({ title: s.title, done: s.done })),
  }
}

function detailTask(task: Task) {
  return {
    ...summarizeTask(task),
    repeatInterval: task.repeatInterval,
    repeatUnit: task.repeatUnit,
    repeatWeekdays: task.repeatWeekdays,
    waitsUntilDue: waitsForDue(task),
    rolling: task.rolling ?? false,
    repeatExceptions: (task.repeatExceptions ?? []).map((r) => ({
      start: padDate(r.start),
      end: padDate(r.end),
    })),
    repeatUntil: task.repeatUntil ? padDate(task.repeatUntil) : null,
    timeframeType: task.timeframeType,
    timekeeperId: task.timekeeperId,
    timerSeconds: task.timerAccumulatedSeconds,
    timerRunning: task.timerStartedAt !== null,
    snoozedUntil: task.snooze,
    snoozeCount: task.snoozeCount ?? 0,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

function ok(data: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent:
      data && typeof data === 'object' && !Array.isArray(data)
        ? data
        : { result: data },
  }
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] }
}

function zodMessage(error: z.ZodError): string {
  return error.issues
    .map((i) =>
      i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message,
    )
    .join('; ')
}

const DEFAULT_BREAKDOWN_DAYS = 90

const GOAL_TIME_RULE =
  "Time counts toward each task's current goal, including completions from before it was linked, so relinking a task moves its past time too. A task that no longer exists (a finished one-off or a deleted task) takes the goal of a current task with the same title if there is one, else the goal it had when it was last done or was given since."

const NOT_FOUND = 'No task with that id. Use list_tasks to find the right id.'

export function registerTools(
  server: McpServer,
  userId: string,
  deps: McpDeps,
): void {
  const tzOf = (timeZone: string | undefined) =>
    tzOffsetMinFor(resolveTimeZone(timeZone))

  // Domain errors (keeper rules, not found) become tool errors the model can read; anything else stays a server error.
  const guard = async (
    run: () => Promise<CallToolResult>,
  ): Promise<CallToolResult> => {
    try {
      return await run()
    } catch (e) {
      if (deps.isNotFound(e)) return fail(NOT_FOUND)
      if (e instanceof z.ZodError) return fail(zodMessage(e))
      if (deps.isGoalError(e)) return fail((e as Error).message)
      // The lib throws plain Errors for rule violations; driver errors are subclasses and stay 500s.
      if (e instanceof Error && e.constructor === Error) return fail(e.message)
      throw e
    }
  }

  server.registerTool(
    'what_to_do_now',
    {
      title: 'What to do now',
      description:
        'The task the user is focused on right now (if any) and their Top Tasks: the ranked list of what to do next, most urgent first. Snoozed tasks are excluded. Use this to answer "what should I do now?". A task with stuck: true has been snoozed far more often than the user usually snoozes before finishing something; offer to break it into steps, move its due date, or drop it.',
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('How many top tasks to return (default 5).'),
        timeZone: timeZoneField,
      }),
      annotations: readOnly,
    },
    ({ limit, timeZone }) =>
      guard(async () => {
        const [top, selection, baseline] = await Promise.all([
          deps.listTopTasks(userId, tzOf(timeZone)),
          deps.getSelection(userId),
          deps.getSnoozeBaseline(userId),
        ])
        const active = top.filter((t) => !isSnoozed(t))
        const focused = selection.selectedTaskId
          ? await deps.getTask(userId, selection.selectedTaskId)
          : null
        const withStuck = (t: Task) => ({
          ...summarizeTask(t),
          snoozeCount: t.snoozeCount ?? 0,
          stuck: isStuck(t, baseline.typicalSnoozes),
        })
        return ok({
          focusedTask: focused ? withStuck(focused) : null,
          topTasks: active.slice(0, limit ?? 5).map(withStuck),
          typicalSnoozesBeforeDone: baseline.typicalSnoozes,
          totalTopTasks: active.length,
        })
      }),
  )

  server.registerTool(
    'list_tasks',
    {
      title: 'List and search tasks',
      description:
        'All of the user\'s tasks, optionally filtered by a search over titles and subtask titles. Sorted by due date. Returns ids to use with the other tools. goal is a goal id (named in list_goals), "upkeep" or "unclassified".',
      inputSchema: z.object({
        query: z
          .string()
          .optional()
          .describe('Case-insensitive text to match in title or subtasks.'),
        includeSnoozed: z
          .boolean()
          .optional()
          .describe('Include snoozed tasks (default true).'),
        unclassifiedOnly: z
          .boolean()
          .optional()
          .describe('Only tasks with no goal that are not upkeep either.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Maximum tasks to return (default 100).'),
      }),
      annotations: readOnly,
    },
    ({ query, includeSnoozed, unclassifiedOnly, limit }) =>
      guard(async () => {
        const q = query?.trim().toLowerCase()
        const matches = (await deps.listTasks(userId))
          .filter((task) => includeSnoozed !== false || !isSnoozed(task))
          .filter(
            (task) => !unclassifiedOnly || goalOf(task) === 'unclassified',
          )
          .filter(
            (task) =>
              !q ||
              task.title.toLowerCase().includes(q) ||
              task.subtasks.some((s) => s.title.toLowerCase().includes(q)),
          )
          .sort((a, b) => padDate(a.due).localeCompare(padDate(b.due)))
        return ok({
          tasks: matches.slice(0, limit ?? 100).map(summarizeTask),
          total: matches.length,
        })
      }),
  )

  server.registerTool(
    'get_task',
    {
      title: 'Get a task',
      description:
        'Full details of one task: schedule, repeat rule, time frame, timer, snooze state and subtasks.',
      inputSchema: z.object({ id: idField }),
      annotations: readOnly,
    },
    ({ id }) =>
      guard(async () => {
        const task = await deps.getTask(userId, id)
        return task ? ok(detailTask(task)) : fail(NOT_FOUND)
      }),
  )

  server.registerTool(
    'get_stats',
    {
      title: 'Get stats',
      description:
        "The user's productivity stats: streaks, minutes done (today, this week, this month, all time), a 6-month heatmap, busiest hours and weekdays, most-done tasks, on-time rate, and snooze stats (snoozes all time and this week, median snoozes before a task gets done).",
      inputSchema: z.object({ timeZone: timeZoneField }),
      annotations: readOnly,
    },
    ({ timeZone }) =>
      guard(async () => ok(await deps.getStats(userId, tzOf(timeZone)))),
  )

  server.registerTool(
    'get_history',
    {
      title: 'Get history for a day',
      description:
        'The tasks the user completed on a given day, with when they finished and how long they took. countedMinutes is what each one credited toward the daily target (its planned or tracked time, whichever is bigger).',
      inputSchema: z.object({
        date: dateField.describe('The day, YYYY-MM-DD.'),
        timeZone: timeZoneField,
      }),
      annotations: readOnly,
    },
    ({ date, timeZone }) =>
      guard(async () => {
        const rows = await deps.getHistory(userId, date, tzOf(timeZone))
        const completed = rows
          .slice()
          .sort(
            (a, b) =>
              new Date(a.completedAt).getTime() -
              new Date(b.completedAt).getTime(),
          )
          .map((row) => ({
            taskId: row.taskId,
            title: row.taskSnapshot.title,
            emoji: row.taskSnapshot.emoji,
            completedAt: row.completedAt,
            minutesSpent: Math.round(historySpentMinutes(row)),
            plannedMinutes: Math.ceil(row.taskSnapshot.timeFrame),
            countedMinutes: historyRowTime(row).countedMinutes,
          }))
        return ok({ date: padDate(date), completed })
      }),
  )

  server.registerTool(
    'get_time_breakdown',
    {
      title: 'Get time breakdown by task',
      description:
        'Where the user\'s time went over a date range: one row per task, most tracked minutes first, with completions, planned minutes, share and cumulative share of all tracked time, snoozes, and the change against the period of the same length just before. Use it for 80/20 questions such as "which tasks take most of my time?". Totals cover the whole range, not just the rows returned. ' +
        'goals has the same minutes per goal, with every active goal listed even at zero, plus "upkeep" and "unclassified"; goalTimeRule says how past time was assigned. Do not read unclassified time as wasted: nobody has said what it is for. If much of it is unclassified, offer to propose links. ' +
        'Read notes in the result: they say when figures are incomplete. ' +
        `nearZeroCompletions were marked done with under ${NEAR_ZERO_SECONDS} seconds tracked, so that task's time may be undercounted (a task whose time is tracked by another task always counts here). estimatedCompletions have no tracked time and use the planned time instead. ` +
        'Grouping: a task keeps its history when renamed, under its latest title; tasks with the same title, ignoring case and extra spaces, are one row, so a deleted and recreated task is counted together. taskId is null when the task no longer exists; finishedTaskId is then the id it had, which set_task_goals accepts. ' +
        'A snooze is counted each time the user snoozes a task or just one of its subtasks; the log does not tell them apart, and an undone snooze still counts. Snoozes of tasks that no longer exist (deleted, or one-offs since completed) cannot be tied to a task: they are only in totals.unattributedSnoozes, and snoozes is null on those rows. ' +
        'A repeating fixed-time task finished after several times its target logs one completion per target reached.',
      inputSchema: z.object({
        startDate: dateField
          .optional()
          .describe(
            `First day, YYYY-MM-DD, inclusive. Defaults to ${DEFAULT_BREAKDOWN_DAYS} days ending on endDate.`,
          ),
        endDate: dateField
          .optional()
          .describe('Last day, YYYY-MM-DD, inclusive. Defaults to today.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Maximum tasks to return (default 50).'),
        timeZone: timeZoneField,
      }),
      annotations: readOnly,
    },
    ({ startDate, endDate, limit, timeZone }) =>
      guard(async () => {
        const zone = resolveTimeZone(timeZone)
        const today = getUserToday(tzOffsetMinFor(zone)).todayKey
        const end = parseDay(endDate ?? today)
        if (!end) return fail('endDate: not a real calendar day')
        const start = parseDay(
          startDate ?? shiftDay(end.utcMs, 1 - DEFAULT_BREAKDOWN_DAYS),
        )
        if (!start) return fail('startDate: not a real calendar day')
        if (start.utcMs > end.utcMs)
          return fail('startDate must be on or before endDate')

        const days = (end.utcMs - start.utcMs) / DAY_MS + 1
        const dayStart = (d: typeof start, plusDays: number) =>
          zonedDayStart(zone, d.year, d.month, d.day + plusDays)
        const period = {
          previousStart: dayStart(start, -days),
          start: dayStart(start, 0),
          end: dayStart(end, 1),
        }
        const breakdown = await deps.getTimeBreakdown(
          userId,
          period,
          limit ?? 50,
        )
        const { totals, previousPeriod } = breakdown

        const notes: Array<string> = []
        if (totals.nearZeroCompletions > 0)
          notes.push(
            `${totals.nearZeroCompletions} of ${totals.completions} completions have under ${NEAR_ZERO_SECONDS} seconds tracked, so time may be undercounted.`,
          )
        if (totals.estimatedCompletions > 0)
          notes.push(
            `${totals.estimatedCompletions} of ${totals.completions} completions are from before time tracking began (mid-May 2026); their planned time is used as tracked time.`,
          )
        if (previousPeriod.estimatedCompletions > 0)
          notes.push(
            `${previousPeriod.estimatedCompletions} of ${previousPeriod.completions} completions in the previous period use planned time, so trends compare tracked time with estimates.`,
          )
        if (period.start < SNOOZE_LOG_START)
          notes.push(
            'Snoozes were not logged before 12 May 2026, so snooze counts miss the earlier part of this range.',
          )
        if (end.utcMs > (parseDay(today)?.utcMs ?? 0))
          notes.push(
            'The range runs past today, so trends compare an unfinished period with a full one.',
          )

        return ok({
          startDate: shiftDay(start.utcMs, 0),
          endDate: shiftDay(end.utcMs, 0),
          days,
          timeZone: zone,
          notes,
          goalTimeRule: GOAL_TIME_RULE,
          totals,
          previousPeriod: {
            startDate: shiftDay(start.utcMs, -days),
            endDate: shiftDay(start.utcMs, -1),
            ...previousPeriod,
          },
          omittedByLimit: breakdown.omittedByLimit,
          goals: breakdown.goals,
          tasks: breakdown.tasks,
        })
      }),
  )

  server.registerTool(
    'get_progress_today',
    {
      title: "Get today's progress",
      description:
        "Today's progress toward the daily target, in minutes: done and still to do, plus the streak, lives left and best streak.",
      inputSchema: z.object({ timeZone: timeZoneField }),
      annotations: readOnly,
    },
    ({ timeZone }) =>
      guard(async () =>
        ok(await deps.getProgressToday(userId, tzOf(timeZone))),
      ),
  )

  server.registerTool(
    'create_task',
    {
      title: 'Create a task',
      description:
        'Add a new task. Only title, emoji and timeFrameMinutes are needed; it is due today unless you give a date. Estimate timeFrameMinutes if the user did not say. A repeating task can stop on a date via repeatUntil ("every Monday until March 3").',
      inputSchema: z.object({
        title: z.string().min(1).describe('Short task title.'),
        emoji: z
          .string()
          .min(1)
          .max(16)
          .describe('One emoji that fits the task.'),
        timeFrameMinutes: z
          .number()
          .positive()
          .describe('How long the task takes, in minutes.'),
        due: dateField
          .optional()
          .describe('Due date, YYYY-MM-DD. Defaults to today.'),
        dueTime: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .optional()
          .describe('Due time, HH:MM 24-hour.'),
        strictDeadline: z
          .boolean()
          .optional()
          .describe(
            'True if missing the due date has real consequences. Defaults to true.',
          ),
        waitsUntilDue: waitsUntilDueField
          .optional()
          .describe(
            'True keeps the task out of the Top Tasks until its due date. Defaults to true.',
          ),
        repeat: repeatOptionSchema
          .optional()
          .describe('Repeat rule; defaults to "No Repeat".'),
        repeatInterval: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('For "Custom": repeat every N units.'),
        repeatUnit: repeatUnitSchema.optional().describe('For "Custom".'),
        repeatWeekdays: weekdaysField.optional(),
        repeatExceptions: repeatExceptionsField
          .optional()
          .describe(
            'Repeating tasks only: date ranges (inclusive) when the task skips its occurrences, e.g. a vacation [{start:"2027-07-01",end:"2027-07-14"}]. Ignored on one-off tasks.',
          ),
        repeatUntil: dateField
          .optional()
          .describe(
            'For a repeating task: the last day an occurrence may fall on, YYYY-MM-DD, on or after the due date. Once the next occurrence would land after it, completing the task removes it like a one-off. Omit to repeat forever.',
          ),
        goal: goalField
          .optional()
          .describe(
            'What the task is for: a goal id from list_goals, or "upkeep". Pass it only when the user said so or approved your suggestion; otherwise omit it (the task starts unclassified) and say which one you would pick.',
          ),
        subtasks: subtasksField.optional(),
        timeZone: timeZoneField,
      }),
      annotations: write(false),
    },
    (args) =>
      guard(async () => {
        const today = getUserToday(tzOf(args.timeZone)).todayKey
        const parsed = taskInputSchema.safeParse(
          withNewTaskDefaults({
            title: args.title,
            emoji: args.emoji,
            due: args.due ?? today,
            dueTime: args.dueTime ?? null,
            strictDeadline: args.strictDeadline,
            ...surfaceFields(args.waitsUntilDue),
            repeat: args.repeat ?? 'No Repeat',
            repeatInterval: args.repeatInterval ?? 1,
            repeatUnit: args.repeatUnit ?? 'day',
            repeatWeekdays: args.repeatWeekdays ?? [
              false,
              false,
              false,
              false,
              false,
              false,
              false,
            ],
            repeatUntil: args.repeatUntil ?? null,
            timeFrame: args.timeFrameMinutes,
            repeatExceptions: args.repeatExceptions ?? [],
            ...(args.goal ? toLink(args.goal) : {}),
            subtasks: (args.subtasks ?? []).map((s) => ({
              title: s.title,
              done: s.done ?? false,
            })),
          }),
        )
        if (!parsed.success) return fail(zodMessage(parsed.error))
        return ok(detailTask(await deps.createTask(userId, parsed.data)))
      }),
  )

  server.registerTool(
    'update_task',
    {
      title: 'Update a task',
      description:
        'Change fields of an existing task, such as its title, due date, time frame, repeat rule (including repeatUntil, the date it stops repeating), skipped date ranges or subtasks. Only the fields you pass change. subtasks and repeatExceptions replace the whole list. To skip a repeating task while the user is away (e.g. "skip my workouts Jul 1–14"), pass addRepeatExceptions: [{start:"2027-07-01",end:"2027-07-14"}]; occurrences inside the range are skipped, and if the task is currently due inside it, its due date moves past the range.',
      inputSchema: z.object({
        id: idField,
        title: z.string().min(1).optional(),
        emoji: z.string().min(1).max(16).optional(),
        due: dateField.optional().describe('New due date, YYYY-MM-DD.'),
        dueTime: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .nullable()
          .optional()
          .describe('HH:MM 24-hour, or null to clear.'),
        strictDeadline: z.boolean().optional(),
        waitsUntilDue: waitsUntilDueField
          .optional()
          .describe(
            'True keeps the task out of the Top Tasks until its due date.',
          ),
        timeFrameMinutes: z.number().positive().optional(),
        repeat: repeatOptionSchema.optional(),
        repeatInterval: z.number().int().positive().optional(),
        repeatUnit: repeatUnitSchema.optional(),
        repeatWeekdays: weekdaysField.optional(),
        repeatExceptions: repeatExceptionsField
          .optional()
          .describe(
            'Repeating tasks only: the full list of inclusive date ranges when the task skips its occurrences. Pass [] to clear.',
          ),
        addRepeatExceptions: repeatExceptionsField
          .optional()
          .describe(
            'Repeating tasks only: date ranges (inclusive) to add to the existing skipped ranges, e.g. a vacation. A single day is start = end.',
          ),
        repeatUntil: dateField
          .nullable()
          .optional()
          .describe(
            'Last day an occurrence may fall on, YYYY-MM-DD (on or after the due date), or null to repeat forever. Cleared when repeat is set to "No Repeat".',
          ),
        goal: goalField
          .optional()
          .describe(
            'A goal id from list_goals, "upkeep", or "unclassified" to clear. Only with the user\'s approval. For several tasks use set_task_goals.',
          ),
        subtasks: subtasksField.optional(),
      }),
      annotations: write(true),
    },
    ({
      id,
      timeFrameMinutes,
      subtasks,
      repeatWeekdays,
      waitsUntilDue,
      repeatExceptions,
      addRepeatExceptions,
      goal,
      ...fields
    }) =>
      guard(async () => {
        const task = await deps.getTask(userId, id)
        if (!task) return fail(NOT_FOUND)
        const defined = Object.fromEntries(
          Object.entries(fields).filter(([, v]) => v !== undefined),
        )
        const parsed = taskInputSchema.safeParse({
          ...taskToInput(task),
          ...defined,
          ...surfaceFields(waitsUntilDue),
          ...(goal ? toLink(goal) : {}),
          ...(repeatWeekdays ? { repeatWeekdays } : {}),
          ...(repeatExceptions || addRepeatExceptions
            ? {
                repeatExceptions: [
                  ...(repeatExceptions ?? task.repeatExceptions ?? []),
                  ...(addRepeatExceptions ?? []),
                ],
              }
            : {}),
          ...(timeFrameMinutes !== undefined
            ? { timeFrame: timeFrameMinutes, timekeeperId: null }
            : {}),
          ...(subtasks
            ? {
                subtasks: subtasks.map((s) => {
                  const prior = task.subtasks.find((p) => p.title === s.title)
                  return {
                    title: s.title,
                    done: s.done ?? prior?.done ?? false,
                    snooze: prior?.snooze,
                  }
                }),
              }
            : {}),
        })
        if (!parsed.success) return fail(zodMessage(parsed.error))
        const updated = await deps.updateTask(userId, id, parsed.data)
        return updated ? ok(detailTask(updated)) : fail(NOT_FOUND)
      }),
  )

  server.registerTool(
    'complete_task',
    {
      title: 'Complete a task',
      description:
        'Mark a task done and log it to history. A repeating task moves on to its next occurrence; a one-off task — or a repeating task whose next occurrence would fall after its repeatUntil date — is removed from the list (nextOccurrence is then null).',
      inputSchema: z.object({ id: idField, timeZone: timeZoneField }),
      annotations: write(false),
    },
    ({ id, timeZone }) =>
      guard(async () => {
        const task = await deps.getTask(userId, id)
        if (!task) return fail(NOT_FOUND)
        const result = await deps.completeTask(userId, id, tzOf(timeZone))
        const next = result.advanced ? await deps.getTask(userId, id) : null
        return ok({
          completed: { id, title: task.title, emoji: task.emoji },
          nextOccurrence: next ? summarizeTask(next) : null,
        })
      }),
  )

  server.registerTool(
    'snooze_task',
    {
      title: 'Snooze a task',
      description:
        'Hide a task from the Top Tasks for one hour ("not now"). If the task has unfinished subtasks, only the next subtask is snoozed unless allSubtasks is true.',
      inputSchema: z.object({
        id: idField,
        allSubtasks: z
          .boolean()
          .optional()
          .describe('Snooze the whole task even if it has open subtasks.'),
      }),
      annotations: write(false),
    },
    ({ id, allSubtasks }) =>
      guard(async () => {
        const { scope } = await deps.snoozeTask(
          userId,
          id,
          allSubtasks ?? false,
        )
        const task = await deps.getTask(userId, id)
        return ok({
          scope,
          task: task ? summarizeTask(task) : null,
          snoozedUntil: task?.snooze ?? null,
        })
      }),
  )

  server.registerTool(
    'unsnooze_task',
    {
      title: 'Unsnooze a task',
      description:
        'Bring a snoozed task (and its snoozed subtasks) back to the active list right away.',
      inputSchema: z.object({ id: idField }),
      annotations: write(true),
    },
    ({ id }) =>
      guard(async () => ok(summarizeTask(await deps.unsnoozeTask(userId, id)))),
  )

  server.registerTool(
    'list_goals',
    {
      title: 'List goals',
      description:
        "The user's goals: the short list of things their time is meant for. Use the ids as the goal of a task. Archived goals are left out unless you ask for them; they still name past time.",
      inputSchema: z.object({
        includeArchived: z.boolean().optional(),
      }),
      annotations: readOnly,
    },
    ({ includeArchived }) =>
      guard(async () => {
        const goals = await deps.listGoals(userId)
        return ok({
          goals: goals.filter((g) => includeArchived || !g.archived),
        })
      }),
  )

  server.registerTool(
    'create_goal',
    {
      title: 'Create a goal',
      description:
        'Add a goal. Goals are the user\'s to name: create one only when they ask for it, in their words. Keep the list short (a handful); a goal is a lasting aim, not a label or a project folder. Work that is necessary but serves no goal is "upkeep", which needs no goal.',
      inputSchema: z.object({ name: goalNameSchema }),
      annotations: write(false),
    },
    ({ name }) => guard(async () => ok(await deps.createGoal(userId, name))),
  )

  server.registerTool(
    'update_goal',
    {
      title: 'Rename, archive or restore a goal',
      description:
        'Change a goal when the user asks. archived: true retires it: it leaves the list, its tasks keep their link, and its past time still shows under its name. archived: false brings it back. Goals cannot be deleted.',
      inputSchema: z.object({
        id: z.string().uuid().describe('The goal id, from list_goals.'),
        name: goalNameSchema.optional(),
        archived: z.boolean().optional(),
      }),
      annotations: write(true),
    },
    ({ id, ...patch }) =>
      guard(async () => ok(await deps.updateGoal(userId, id, patch))),
  )

  server.registerTool(
    'set_task_goals',
    {
      title: 'Link tasks to goals',
      description:
        'Save what many tasks are for, in one call. First show the user your proposed link for each task, ask about the ones you are unsure of, and wait for their approval; then pass only the links they approved. Leave a task unclassified rather than guess. ' +
        'Find candidates with list_tasks (unclassifiedOnly) and, for finished or deleted tasks, the finishedTaskId rows of get_time_breakdown, biggest first. Linking a finished task also covers other finished tasks with the same title. ' +
        'Nothing is saved if a goal id is wrong. Task ids that match nothing are returned in notFound; the rest are saved.',
      inputSchema: z.object({
        links: z
          .array(
            z.object({
              taskId: z
                .string()
                .uuid()
                .describe('A task id, or a finishedTaskId.'),
              goal: goalField,
            }),
          )
          .min(1)
          .max(200),
      }),
      annotations: write(true),
    },
    ({ links }) =>
      guard(async () => {
        const result = await deps.setTaskLinks(
          userId,
          links.map(({ taskId, goal }) => ({ taskId, ...toLink(goal) })),
        )
        return ok({
          saved: result.live.length + result.finished.length,
          savedOnFinishedTasks: result.finished.length,
          notFound: result.notFound,
        })
      }),
  )
}

export function createDtnMcpServer(userId: string, deps: McpDeps): McpServer {
  // The tool list never changes; advertising listChanged makes subscriptions/listen hold an SSE stream open until the function times out.
  const server = new McpServer(SERVER_INFO, {
    instructions: INSTRUCTIONS,
    capabilities: { tools: { listChanged: false } },
  })
  registerTools(server, userId, deps)
  return server
}
