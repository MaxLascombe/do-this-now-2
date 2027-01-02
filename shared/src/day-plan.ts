import { historyRowTime } from './history-time'
import type { ProgressTodayResult } from './api-client'
import { minutesOfDayToHHMM } from './settings'
import { isSnoozed } from './task-sorting'
import { applyFullCompletion } from './task-transitions'
import { MINUTES_IN_DAY, minutesToHours } from './time'
import { currentTimerSeconds } from './timer-utils'
import type { Task } from './types'

// The Day Plan (CONTEXT.md): the Top Tasks laid end to end from now to
// bedtime, in the order the server ranked them. All times are minutes of the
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

export type DayPlanWin =
  | { kind: 'won' }
  // `block` indexes the one whose completion wins the day.
  | { kind: 'at'; minutesOfDay: number; block: number }
  | { kind: 'short'; minutes: number }

export type DayPlan = {
  nowMin: number
  startMin: number
  endMin: number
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

export function buildDayPlan(opts: {
  tasks: ReadonlyArray<Task>
  progress: Pick<
    ProgressTodayResult,
    'done' | 'lives' | 'todo' | 'workdayStartMin' | 'workdayEndMin'
  >
  now: Date
}): DayPlan {
  const { progress, now } = opts
  const tasks = opts.tasks.filter((t) => !isSnoozed(t))
  const nowMin = now.getHours() * 60 + now.getMinutes()
  const startMin = Math.max(nowMin, progress.workdayStartMin)
  // Up past bedtime: plan what's left of the calendar day instead.
  const endMin =
    nowMin < progress.workdayEndMin ? progress.workdayEndMin : MINUTES_IN_DAY

  let needed = progress.todo - progress.done - progress.lives
  let win: DayPlanWin | null = needed <= 0 ? { kind: 'won' } : null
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
    blocks,
    win: win ?? { kind: 'short', minutes: Math.ceil(needed) },
    leftOut: tasks.length - blocks.length,
  }
}

const PX_PER_MIN = 1.5
// Short tasks stretch to a readable row; the hour lines stretch with them.
const MIN_BLOCK_PX = 30
const WIN_GAP_PX = 32

export type DayLayout = {
  height: number
  blocks: Array<{ block: DayPlanBlock; top: number; height: number }>
  hours: Array<{ min: number; top: number }>
  // null before wake-up, when the plan hasn't started.
  nowTop: number | null
  // null when the day is already won, or isn't won in this order.
  winTop: number | null
}

export function layoutDayPlan(plan: DayPlan): DayLayout {
  const gridStart = Math.floor(plan.startMin / 60) * 60
  const segments: Array<{
    from: number
    to: number
    top: number
    height: number
  }> = []
  let y = 0
  const push = (from: number, to: number, height: number) => {
    segments.push({ from, to, top: y, height })
    y += height
  }
  push(gridStart, plan.startMin, (plan.startMin - gridStart) * PX_PER_MIN)
  const nowTop = plan.nowMin >= plan.startMin ? y : null

  let winTop: number | null = null
  const winBlock = plan.win.kind === 'at' ? plan.win.block : -1
  const blocks = plan.blocks.map((block, i) => {
    const top = y
    const height = Math.max(
      MIN_BLOCK_PX,
      (block.endMin - block.startMin) * PX_PER_MIN,
    )
    push(block.startMin, block.endMin, height)
    if (i === winBlock) {
      winTop = y + WIN_GAP_PX / 2
      y += WIN_GAP_PX
    }
    return { block, top, height }
  })
  const lastMin = plan.blocks.at(-1)?.endMin ?? plan.startMin
  push(lastMin, plan.endMin, (plan.endMin - lastMin) * PX_PER_MIN)

  const topOf = (min: number): number => {
    const s = segments.find((x) => x.to > x.from && min >= x.from && min <= x.to)
    return s ? s.top + ((min - s.from) / (s.to - s.from)) * s.height : y
  }
  const hours: DayLayout['hours'] = []
  for (let min = gridStart; min <= plan.endMin; min += 60) {
    hours.push({ min, top: topOf(min) })
  }
  return { height: y, blocks, hours, nowTop, winTop }
}

const clock = (min: number) => minutesOfDayToHHMM(min % MINUTES_IN_DAY)

// "14:05 – 14:35"; midnight reads 00:00, like bedtime everywhere else.
export const formatBlockTime = (b: DayPlanBlock): string =>
  `${clock(b.startMin)} – ${clock(b.endMin)}`

// The line under the heading: when this order wins the day, or how far off.
export const describeDayWin = (win: DayPlanWin): string => {
  if (win.kind === 'won') return 'Day already won'
  if (win.kind === 'at') return `Win the day at ${clock(win.minutesOfDay)}`
  return `${minutesToHours(win.minutes)} short of winning by bedtime`
}

export const describeLeftOut = (count: number): string | null =>
  count === 0
    ? null
    : `${count} more task${count === 1 ? " doesn't" : "s don't"} fit before bedtime`
