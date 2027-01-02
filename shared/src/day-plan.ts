import { historyRowTime, historySpentMinutes } from './history-time'
import type { ProgressTodayResult } from './api-client'
import { minutesOfDayToHHMM } from './settings'
import { isSnoozed } from './task-sorting'
import { applyFullCompletion } from './task-transitions'
import { MINUTES_IN_DAY, minutesToHours } from './time'
import { currentTimerSeconds } from './timer-utils'
import type { HistoryEntry, Task } from './types'

// The Day Plan (CONTEXT.md): what was completed today, then the Top Tasks laid end to end from now to
// bedtime, in the order the server ranked them, after the task in hand. All times are minutes of the
// user's local day.

export type DayPlanBlock = {
  task: Task
  startMin: number
  endMin: number
  // Work left on the task (plan minus what its timer already holds).
  minutes: number
  // Bedtime lands before this one is finished, so it earns nothing today.
  cutOff: boolean
}

// A completion from earlier today. History knows when a task was finished and
// how long it took, not when it was worked on, so the block is a guess: it
// ends at the completion and reaches back at most to the one before.
export type DayDoneBlock = {
  id: string
  title: string
  emoji: string
  startMin: number
  endMin: number
  trackedMinutes: number
}

export type DayPlanWin =
  // `at`: the completion that won it; null when Lives covered the whole target.
  | { kind: 'won'; at: { minutesOfDay: number; doneBlock: number } | null }
  // `block` indexes the one whose completion wins the day.
  | { kind: 'at'; minutesOfDay: number; block: number }
  | { kind: 'short'; minutes: number }

export type DayPlan = {
  nowMin: number
  startMin: number
  endMin: number
  done: DayDoneBlock[]
  blocks: DayPlanBlock[]
  win: DayPlanWin
  // Top Tasks that never get a start before bedtime.
  leftOut: number
}

// Time left on a task, and the Done Minutes finishing it then would credit.
function projectTask(task: Task, now: Date) {
  const elapsed = currentTimerSeconds(task, now)
  // A Child's time lives on its Keeper: it takes and credits nothing itself.
  const planSeconds = task.timekeeperId ? 0 : task.timeFrame * 60
  const { completions, snapshot, actualSecondsPerRow } = applyFullCompletion({
    task,
    actualSeconds: Math.max(elapsed, planSeconds),
    now,
  })
  const perRow = historyRowTime({
    taskSnapshot: snapshot,
    actualSeconds: actualSecondsPerRow,
  }).countedMinutes
  return {
    minutes: Math.ceil(Math.max(0, planSeconds - elapsed) / 60),
    credit: completions * perRow,
  }
}

function buildDone(
  history: ReadonlyArray<HistoryEntry>,
  nowMin: number,
  neededBefore: number,
) {
  // One Done can write several rows (a fixed repeat catching up).
  const groups = new Map<string, HistoryEntry[]>()
  for (const e of history) {
    const key = `${e.taskId ?? e.id}@${new Date(e.completedAt).getTime()}`
    groups.set(key, [...(groups.get(key) ?? []), e])
  }
  const sorted = [...groups.values()].sort(
    ([a], [b]) =>
      new Date(a.completedAt).getTime() - new Date(b.completedAt).getTime(),
  )
  const done: DayDoneBlock[] = []
  let wonAt: { minutesOfDay: number; doneBlock: number } | null = null
  let needed = neededBefore
  let previousEnd = 0
  for (const rows of sorted) {
    const at = new Date(rows[0].completedAt)
    // `now` ticks once a minute, so a fresh completion can be just past it.
    const endMin = Math.min(nowMin, at.getHours() * 60 + at.getMinutes())
    const trackedMinutes = Math.round(
      rows.reduce((sum, r) => sum + historySpentMinutes(r), 0),
    )
    done.push({
      id: rows[0].id,
      title: rows[0].taskSnapshot.title,
      emoji: rows[0].taskSnapshot.emoji,
      startMin: Math.max(previousEnd, endMin - trackedMinutes),
      endMin,
      trackedMinutes,
    })
    previousEnd = endMin
    const wasShort = needed > 0
    for (const r of rows) needed -= historyRowTime(r).countedMinutes
    if (wasShort && needed <= 0) {
      wonAt = { minutesOfDay: endMin, doneBlock: done.length - 1 }
    }
  }
  return { done, wonAt }
}

export function buildDayPlan(opts: {
  tasks: ReadonlyArray<Task>
  // What the user is on now: the Selected Task, then its Keeper if it's a
  // Child. Goes first whatever its rank or snooze.
  current?: ReadonlyArray<Task>
  // Today's completions, in any order.
  history?: ReadonlyArray<HistoryEntry>
  progress: Pick<
    ProgressTodayResult,
    'done' | 'lives' | 'todo' | 'workdayStartMin' | 'workdayEndMin'
  >
  now: Date
}): DayPlan {
  const { progress, now, current = [], history = [] } = opts
  const currentIds = new Set(current.map((t) => t.id))
  const tasks = [
    ...current,
    ...opts.tasks.filter((t) => !isSnoozed(t) && !currentIds.has(t.id)),
  ]
  const nowMin = now.getHours() * 60 + now.getMinutes()
  const startMin = Math.max(nowMin, progress.workdayStartMin)
  // Up past bedtime: plan what's left of the calendar day instead.
  const endMin =
    nowMin < progress.workdayEndMin ? progress.workdayEndMin : MINUTES_IN_DAY

  const { done, wonAt } = buildDone(
    history,
    nowMin,
    progress.todo - progress.lives,
  )
  let needed = progress.todo - progress.done - progress.lives
  let win: DayPlanWin | null = needed <= 0 ? { kind: 'won', at: wonAt } : null
  const blocks: DayPlanBlock[] = []
  let cursor = startMin
  for (const task of tasks) {
    if (cursor >= endMin) break
    const { minutes, credit } = projectTask(task, now)
    const cutOff = cursor + minutes > endMin
    const blockEnd = cutOff ? endMin : cursor + minutes
    blocks.push({ task, startMin: cursor, endMin: blockEnd, minutes, cutOff })
    cursor = blockEnd
    if (cutOff) continue
    // Only a completion counts, so the day is won at the end of a block.
    needed -= credit
    if (!win && needed <= 0) {
      win = { kind: 'at', minutesOfDay: blockEnd, block: blocks.length - 1 }
    }
  }

  return {
    nowMin,
    startMin,
    endMin,
    done,
    blocks,
    win: win ?? { kind: 'short', minutes: Math.ceil(needed) },
    leftOut: tasks.length - blocks.length,
  }
}

const PX_PER_MIN = 1.5
// Short tasks stretch to a readable row; the hour lines stretch with them.
const MIN_BLOCK_PX = 30
const WIN_GAP_PX = 32

type Placed<T> = { block: T; top: number; height: number }

export type DayLayout = {
  height: number
  done: Placed<DayDoneBlock>[]
  blocks: Placed<DayPlanBlock>[]
  hours: Array<{ min: number; top: number }>
  // null before wake-up with nothing done yet: the day hasn't started.
  nowTop: number | null
  // The green line; null when no completion, past or planned, wins the day.
  win: { minutesOfDay: number; top: number } | null
}

export function layoutDayPlan(plan: DayPlan): DayLayout {
  const firstMin = Math.min(plan.startMin, plan.done.at(0)?.startMin ?? Infinity)
  const gridStart = Math.floor(firstMin / 60) * 60
  const segments: Array<{
    from: number
    to: number
    top: number
    height: number
  }> = []
  let y = 0
  let cursor = gridStart
  const advance = (to: number, minHeight = 0) => {
    const top = y
    const height = Math.max(minHeight, (to - cursor) * PX_PER_MIN)
    segments.push({ from: cursor, to, top, height })
    y += height
    cursor = to
    return { top, height }
  }
  let win: DayLayout['win'] = null
  const placeWin = (minutesOfDay: number) => {
    win = { minutesOfDay, top: y + WIN_GAP_PX / 2 }
    y += WIN_GAP_PX
  }

  const wonAt = plan.win.kind === 'won' ? plan.win.at : null
  const done = plan.done.map((block, i) => {
    advance(block.startMin)
    const placed = { block, ...advance(block.endMin, MIN_BLOCK_PX) }
    if (wonAt?.doneBlock === i) placeWin(wonAt.minutesOfDay)
    return placed
  })

  let nowTop: number | null = null
  if (plan.nowMin >= plan.startMin || done.length > 0) {
    advance(plan.nowMin)
    nowTop = y
  }
  advance(plan.startMin)

  const winsAt = plan.win.kind === 'at' ? plan.win : null
  const blocks = plan.blocks.map((block, i) => {
    const placed = { block, ...advance(block.endMin, MIN_BLOCK_PX) }
    if (winsAt?.block === i) placeWin(winsAt.minutesOfDay)
    return placed
  })
  advance(plan.endMin)

  const topOf = (min: number): number => {
    const s = segments.find((x) => x.to > x.from && min >= x.from && min <= x.to)
    return s ? s.top + ((min - s.from) / (s.to - s.from)) * s.height : y
  }
  const hours: DayLayout['hours'] = []
  for (let min = gridStart; min <= plan.endMin; min += 60) {
    hours.push({ min, top: topOf(min) })
  }
  return { height: y, done, blocks, hours, nowTop, win }
}

const clock = (min: number) => minutesOfDayToHHMM(min % MINUTES_IN_DAY)

// "14:05 – 14:35"; midnight reads 00:00, like bedtime everywhere else.
export const formatBlockTime = (b: DayPlanBlock): string =>
  `${clock(b.startMin)} – ${clock(b.endMin)}`

// A block's right-hand label. Nothing left on a task that has a plan means its
// timer already passed it.
export const formatBlockLength = (b: DayPlanBlock): string => {
  if (b.cutOff) return 'past bedtime'
  if (b.minutes === 0 && !b.task.timekeeperId) return 'over plan'
  return minutesToHours(b.minutes)
}

// "done 14:10 · 0h30"; no length when nothing was on the timer.
export const formatDoneTime = (b: DayDoneBlock): string =>
  ['done ' + clock(b.endMin), formatDoneLength(b)].filter(Boolean).join(' · ')

export const formatDoneLength = (b: DayDoneBlock): string =>
  b.trackedMinutes > 0 ? minutesToHours(b.trackedMinutes) : ''

// The line under the heading: when this order wins the day, or how far off.
export const describeDayWin = (win: DayPlanWin): string => {
  if (win.kind === 'won') {
    return win.at
      ? `Day won at ${clock(win.at.minutesOfDay)}`
      : 'Day already won'
  }
  if (win.kind === 'at') return `Win the day at ${clock(win.minutesOfDay)}`
  return `${minutesToHours(win.minutes)} short of winning by bedtime`
}

export const describeLeftOut = (count: number): string | null =>
  count === 0
    ? null
    : `${count} more task${count === 1 ? " doesn't" : "s don't"} fit before bedtime`
