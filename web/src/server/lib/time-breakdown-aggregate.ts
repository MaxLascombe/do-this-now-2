import { historyRowTime, historySpentMinutes } from '@dtn/shared/history-time'
import { isClassified, linkOf } from '@dtn/shared/goals'
import { normalizeTitle } from './normalize-title'
import type { Goal, TaskLink } from '@dtn/shared/goals'
import type { RepeatOption } from '@dtn/shared/types'

// Pure half of getTimeBreakdown, free of the database so it can be unit-tested.

// Under this much tracked time, a completion likely had no timer running.
export const NEAR_ZERO_SECONDS = 30

// The first snooze in task_events; earlier snoozes were never logged.
export const SNOOZE_LOG_START = new Date('2026-05-12T00:00:00Z')

// [start, end) is the range; [previousStart, start) is what trends compare to.
export type BreakdownPeriod = { previousStart: Date; start: Date; end: Date }

// goalId and upkeep: the link in the snapshot, used once the task is gone.
export type BreakdownRow = TaskLink & {
  taskId: string | null
  // The oldest snapshots have no id or emoji.
  snapshotId: string | null
  title: string
  emoji: string | null
  repeat: RepeatOption | null
  timeFrame: number | null
  actualSeconds: number | null
  completedAt: Date
}

export type BreakdownInput = {
  // Completions in [previousStart, end), oldest first.
  rows: ReadonlyArray<BreakdownRow>
  liveTasks: ReadonlyArray<
    TaskLink & {
      id: string
      title: string
      emoji: string
      repeat: RepeatOption
    }
  >
  // Archived ones included.
  goals: ReadonlyArray<Goal>
  // Snooze counts in [start, end); null taskId = the task no longer exists.
  snoozes: ReadonlyArray<{ taskId: string | null; count: number }>
}

// A goal id, or one of the two other things a task can be.
export type GoalKey = string | 'upkeep' | 'unclassified'

export type GoalBreakdown = {
  goal: GoalKey
  // Null for upkeep and unclassified.
  goalName: string | null
  archived: boolean
  completions: number
  trackedMinutes: number
  sharePercent: number
  previousTrackedMinutes: number
  changeMinutes: number
}

export type TaskBreakdown = {
  title: string
  emoji: string
  taskId: string | null
  // When the task no longer exists, the id it had, so it can still be linked.
  finishedTaskId: string | null
  goal: GoalKey
  goalName: string | null
  repeat: RepeatOption | null
  completions: number
  trackedMinutes: number
  plannedMinutes: number
  sharePercent: number
  cumulativeSharePercent: number
  nearZeroCompletions: number
  estimatedCompletions: number
  // Null when the task is gone: its snoozes can't be told apart any more.
  snoozes: number | null
  trend: {
    previousCompletions: number
    previousTrackedMinutes: number
    changeMinutes: number
    // Null when nothing was tracked in the previous period.
    changePercent: number | null
  }
}

export type TimeBreakdown = {
  totals: {
    tasks: number
    completions: number
    trackedMinutes: number
    plannedMinutes: number
    nearZeroCompletions: number
    estimatedCompletions: number
    snoozes: number
    unattributedSnoozes: number
  }
  previousPeriod: {
    completions: number
    trackedMinutes: number
    estimatedCompletions: number
    // Done in the previous period, but neither done nor snoozed in this one.
    tasksNotInRange: number
    trackedMinutesNotInRange: number
  }
  omittedByLimit: { tasks: number; trackedMinutes: number }
  // Every active goal (even at zero), upkeep and unclassified.
  goals: Array<GoalBreakdown>
  tasks: Array<TaskBreakdown>
}

const newTally = () => ({
  completions: 0,
  tracked: 0,
  planned: 0,
  nearZero: 0,
  estimated: 0,
})
type Tally = ReturnType<typeof newTally>

function addRow(tally: Tally, row: BreakdownRow) {
  const entry = {
    actualSeconds: row.actualSeconds,
    taskSnapshot: { timeFrame: row.timeFrame ?? 0 },
  }
  tally.completions++
  tally.tracked += historySpentMinutes(entry)
  tally.planned += historyRowTime(entry).plannedMinutes
  if (row.actualSeconds === null) tally.estimated++
  else if (row.actualSeconds < NEAR_ZERO_SECONDS) tally.nearZero++
}

const round1 = (n: number) => Math.round(n * 10) / 10
const percent = (part: number, whole: number) =>
  whole > 0 ? round1((part / whole) * 100) : 0

export function aggregateTimeBreakdown(
  { rows, liveTasks, snoozes, goals }: BreakdownInput,
  { start }: BreakdownPeriod,
  limit: number,
): TimeBreakdown {
  const liveById = new Map(liveTasks.map((t) => [t.id, t]))
  const idOf = (row: BreakdownRow) => row.snapshotId ?? row.taskId

  // A row belongs to its task's current title, or for a deleted task the last
  // title it had, so renames stay together. Grouping by that title then joins
  // a recreated task to its predecessor.
  const lastTitleById = new Map<string, string>()
  for (const row of rows) {
    const id = idOf(row)
    if (id) lastTitleById.set(id, row.title)
  }
  const keyOf = (row: BreakdownRow) => {
    const id = idOf(row)
    const title = id
      ? (liveById.get(id)?.title ?? lastTitleById.get(id))
      : undefined
    return normalizeTitle(title ?? row.title)
  }

  type Group = {
    current: Tally
    previous: Tally
    snoozes: number
    last: BreakdownRow | null
    live: BreakdownInput['liveTasks'][number] | null
    // The latest link its rows were saved with; used when nothing is live.
    savedLink: TaskLink | null
  }
  const groups = new Map<string, Group>()
  const groupFor = (key: string) => {
    let group = groups.get(key)
    if (!group) {
      group = {
        current: newTally(),
        previous: newTally(),
        snoozes: 0,
        last: null,
        live: null,
        savedLink: null,
      }
      groups.set(key, group)
    }
    return group
  }

  const current = newTally()
  const previous = newTally()
  for (const row of rows) {
    const group = groupFor(keyOf(row))
    const inRange = row.completedAt >= start
    addRow(inRange ? group.current : group.previous, row)
    addRow(inRange ? current : previous, row)
    group.last = row
    if (isClassified(row)) group.savedLink = linkOf(row)
    // If live tasks share a title, the last one completed represents them.
    group.live = liveById.get(idOf(row) ?? '') ?? group.live
  }

  let snoozeTotal = 0
  let unattributedSnoozes = 0
  for (const { taskId, count } of snoozes) {
    snoozeTotal += count
    const live = taskId ? liveById.get(taskId) : undefined
    if (live) groupFor(normalizeTitle(live.title)).snoozes += count
    else unattributedSnoozes += count
  }
  // Recreated tasks not completed yet, and tasks that were only snoozed.
  for (const live of liveTasks) {
    const group = groups.get(normalizeTitle(live.title))
    if (group && !group.live) group.live = live
  }

  const goalById = new Map(goals.map((g) => [g.id, g]))
  const goalKey = (link: TaskLink | null): GoalKey => {
    if (link?.upkeep) return 'upkeep'
    return link?.goalId && goalById.has(link.goalId)
      ? link.goalId
      : 'unclassified'
  }
  const linkFor = (g: Group) => g.live ?? g.savedLink

  // A row counts toward its own live task's link, so two live tasks that
  // share a title keep their own goals. Runs after the groups are complete.
  const byGoal = new Map<GoalKey, { current: Tally; previous: Tally }>()
  const goalTally = (key: GoalKey) => {
    let tally = byGoal.get(key)
    if (!tally) {
      tally = { current: newTally(), previous: newTally() }
      byGoal.set(key, tally)
    }
    return tally
  }
  for (const goal of goals) if (!goal.archived) goalTally(goal.id)
  goalTally('upkeep')
  goalTally('unclassified')
  for (const row of rows) {
    const own = liveById.get(idOf(row) ?? '')
    const tally = goalTally(goalKey(own ?? linkFor(groupFor(keyOf(row)))))
    addRow(row.completedAt >= start ? tally.current : tally.previous, row)
  }
  const goalRows = [...byGoal]
    .sort(([, a], [, b]) => b.current.tracked - a.current.tracked)
    .map(
      ([key, t]): GoalBreakdown => ({
        goal: key,
        goalName: goalById.get(key)?.name ?? null,
        archived: goalById.get(key)?.archived ?? false,
        completions: t.current.completions,
        trackedMinutes: round1(t.current.tracked),
        sharePercent: percent(t.current.tracked, current.tracked),
        previousTrackedMinutes: round1(t.previous.tracked),
        changeMinutes: round1(t.current.tracked - t.previous.tracked),
      }),
    )

  const isInRange = (g: Group) => g.current.completions > 0 || g.snoozes > 0
  const all = [...groups.values()]
  const inRange = all
    .filter(isInRange)
    .sort(
      (a, b) =>
        b.current.tracked - a.current.tracked ||
        b.current.completions - a.current.completions ||
        b.snoozes - a.snoozes,
    )
  const notInRange = all.filter((g) => !isInRange(g))

  let cumulative = 0
  const tasks = inRange.slice(0, limit).map((g): TaskBreakdown => {
    cumulative += g.current.tracked
    const change = g.current.tracked - g.previous.tracked
    const goal = goalKey(linkFor(g))
    return {
      title: g.live?.title ?? g.last?.title ?? '',
      emoji: g.live?.emoji ?? g.last?.emoji ?? '📝',
      taskId: g.live?.id ?? null,
      finishedTaskId: !g.live && g.last ? idOf(g.last) : null,
      goal,
      goalName: goalById.get(goal)?.name ?? null,
      repeat: g.live?.repeat ?? g.last?.repeat ?? null,
      completions: g.current.completions,
      trackedMinutes: round1(g.current.tracked),
      plannedMinutes: round1(g.current.planned),
      sharePercent: percent(g.current.tracked, current.tracked),
      cumulativeSharePercent: percent(cumulative, current.tracked),
      nearZeroCompletions: g.current.nearZero,
      estimatedCompletions: g.current.estimated,
      snoozes: g.live ? g.snoozes : null,
      trend: {
        previousCompletions: g.previous.completions,
        previousTrackedMinutes: round1(g.previous.tracked),
        changeMinutes: round1(change),
        changePercent:
          g.previous.tracked > 0 ? percent(change, g.previous.tracked) : null,
      },
    }
  })

  return {
    totals: {
      tasks: inRange.length,
      completions: current.completions,
      trackedMinutes: round1(current.tracked),
      plannedMinutes: round1(current.planned),
      nearZeroCompletions: current.nearZero,
      estimatedCompletions: current.estimated,
      snoozes: snoozeTotal,
      unattributedSnoozes,
    },
    previousPeriod: {
      completions: previous.completions,
      trackedMinutes: round1(previous.tracked),
      estimatedCompletions: previous.estimated,
      tasksNotInRange: notInRange.length,
      trackedMinutesNotInRange: round1(
        notInRange.reduce((sum, g) => sum + g.previous.tracked, 0),
      ),
    },
    omittedByLimit: {
      tasks: inRange.length - tasks.length,
      trackedMinutes: round1(
        inRange.slice(limit).reduce((sum, g) => sum + g.current.tracked, 0),
      ),
    },
    goals: goalRows,
    tasks,
  }
}
