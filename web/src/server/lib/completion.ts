import { and, eq, gte } from 'drizzle-orm'

import { staysInJumpBackOnComplete } from '@dtn/shared/jump-back'
import { history, tasks } from '@dtn/shared/schema'
import { isSnoozed } from '@dtn/shared/task-sorting'
import {
  ESTIMATE_WINDOW_DAYS,
  applyFullCompletion,
  completeTaskTransition,
} from '@dtn/shared/task-transitions'
import { getUserToday } from '@dtn/shared/helpers'
import { completesWhenStopped } from '@dtn/shared/timer-utils'
import { finalizeTodayProgress } from './progress'
import { clearSelectionIfTx, dropRecentTx, lockSelectedIdTx } from './selection'
import { addToBetweenTx } from './between'
import {
  clockRunningForTx,
  clockSuppressed,
  currentTimerSeconds,
  loadTask,
  pauseOtherRunningTimers,
  pauseTimerTx,
} from './timer-core'
import type { Conn } from './timer-core'
import type { Task } from '@dtn/shared/schema'

// Thrown when an action targets a task id that doesn't exist (e.g. a stale
// client acting on a task deleted elsewhere). REST routes map it to 404.
export class TaskNotFoundError extends Error {}

// What an action on `taskId` needs to know before it runs (ADR-0009): was it
// the Selected Task, and was the clock running? Locks the pointer row.
export type LeaveCtx = { wasSelected: boolean; clockRunning: boolean }

export async function leaveCtxTx(
  conn: Conn,
  userId: string,
  taskId: string,
): Promise<LeaveCtx> {
  const selected = await lockSelectedIdTx(conn, userId)
  const wasSelected = selected === taskId
  return {
    wasSelected,
    clockRunning:
      wasSelected && (await clockRunningForTx(conn, userId, taskId)),
  }
}

// After the action: if it took the selection away from a running clock, bank
// that clock (a Child's Keeper included) so the auto-flow's start can't
// auto-complete it. Whether Between Time then runs is settleClockTx's call,
// made last by the action. True when the task lost its selection.
export async function settleLeaveTx(
  conn: Conn,
  userId: string,
  taskId: string,
  ctx: LeaveCtx,
  now: Date,
): Promise<boolean> {
  if (!ctx.wasSelected) return false
  if ((await lockSelectedIdTx(conn, userId)) === taskId) return false
  if (ctx.clockRunning) {
    await pauseOtherRunningTimers(conn, userId, null, now)
    // Outside the app (withoutClock) settleClockTx starts nothing, but a
    // running clock still carries on as Between Time (ADR-0009).
    if (clockSuppressed()) await addToBetweenTx(conn, userId, 0, true, now)
  }
  return true
}

export type CompleteTxResult = {
  advanced: boolean
  historyId: string | null
  left: boolean
  // The row was deleted: a one-off, or a series that ended (Repeat until).
  deleted: boolean
}

// Seconds of a fluid task's earlier sessions that its estimate averages: the
// user's last ESTIMATE_WINDOW_DAYS calendar days, today included. Skips
// sessions the user left out, rows from before the timer (no seconds), and
// completions from when the task was fixed or a Child — those record a target
// or zero, not a measured time.
async function recentSessionSecondsTx(
  tx: Conn,
  userId: string,
  task: Task,
  now: Date,
  tzOffsetMin: number,
): Promise<number[]> {
  const since = new Date(getUserToday(tzOffsetMin, now).todayUtcStart)
  since.setUTCDate(since.getUTCDate() - (ESTIMATE_WINDOW_DAYS - 1))
  const rows = await tx
    .select({
      seconds: history.actualSeconds,
      snapshot: history.taskSnapshot,
    })
    .from(history)
    .where(
      and(
        eq(history.userId, userId),
        eq(history.taskId, task.id),
        gte(history.completedAt, since),
        eq(history.countsTowardEstimate, true),
      ),
    )
  return rows.flatMap(({ seconds, snapshot }) =>
    seconds !== null &&
    snapshot.timeframeType === 'fluid' &&
    !snapshot.timekeeperId
      ? [seconds]
      : [],
  )
}

// The transactional heart of a completion, shared by Done and stopTimerTx.
export async function completeTaskTx(
  tx: Conn,
  userId: string,
  id: string,
  now: Date,
  tzOffsetMin: number,
  {
    countMeasurement = true,
    keepSelection = false,
  }: { countMeasurement?: boolean; keepSelection?: boolean } = {},
): Promise<CompleteTxResult> {
  const leave = await leaveCtxTx(tx, userId, id)
  const task = await loadTask(tx, userId, id)
  if (!task) throw new TaskNotFoundError('Task not found')

  // Rolling tasks reschedule from the user's calendar day, not UTC's.
  const today = getUserToday(tzOffsetMin, now).todayDate
  const transition = completeTaskTransition(task, now, today)

  if (transition.kind === 'advance-subtask') {
    // Completing the last actionable subtask leaves the task snoozed —
    // bank the running timer, mirroring the snooze path.
    const timerFields =
      task.timerStartedAt && isSnoozed(transition.nextTask)
        ? {
            timerStartedAt: null,
            timerAccumulatedSeconds: currentTimerSeconds(task, now),
          }
        : {}
    await tx
      .update(tasks)
      .set({
        subtasks: transition.nextTask.subtasks,
        updatedAt: now,
        ...timerFields,
      })
      .where(and(eq(tasks.userId, userId), eq(tasks.id, task.id)))
    // Advancing to the next subtask keeps the task in the Focus View —
    // unless completing this subtask snoozed the whole task away (every
    // subtask left is snoozed), in which case it leaves the active list like
    // a whole-task Snooze: deselected, and `left` so the caller's Done flows
    // to the next Top Task exactly as it would for that Snooze.
    let left = false
    if (isSnoozed(transition.nextTask)) {
      await clearSelectionIfTx(tx, userId, task.id, now)
      // Stays in Jump Back In, hidden while snoozed (like a task snooze).
      left = await settleLeaveTx(tx, userId, task.id, leave, now)
    }
    return { advanced: false, historyId: null, left, deleted: false }
  }

  // Full completion: hand off to applyFullCompletion which figures out
  // how many history rows to write (1 for fluid / one-shot / child;
  // floor(timer/target) for repeating fixed), the per-row credit, the
  // carryover seconds for the next instance, and whether the task row
  // should be updated or deleted.
  const actualSeconds = currentTimerSeconds(task, now)
  const result = applyFullCompletion({
    task,
    actualSeconds,
    now,
    countMeasurement,
    recentSeconds:
      task.timeframeType === 'fluid' && countMeasurement
        ? await recentSessionSecondsTx(tx, userId, task, now, tzOffsetMin)
        : [],
    today,
  })

  // All N history rows share the same snapshot. Inserting in a single
  // .values([...]) call so Drizzle batches into one INSERT.
  const rows = Array.from({ length: result.completions }, () => ({
    userId,
    taskId: task.id,
    taskSnapshot: result.snapshot,
    actualSeconds: result.actualSecondsPerRow,
    countsTowardEstimate: countMeasurement,
    completedAt: now,
  }))
  const inserted = await tx
    .insert(history)
    .values(rows)
    .returning({ id: history.id })

  if (result.nextTask === null) {
    await tx
      .delete(tasks)
      .where(and(eq(tasks.userId, userId), eq(tasks.id, task.id)))
  } else {
    await tx
      .update(tasks)
      .set({
        due: result.nextTask.due,
        subtasks: result.nextTask.subtasks,
        timeFrame: result.nextTask.timeFrame,
        measurementCount: result.nextTask.measurementCount,
        snoozeCount: result.nextTask.snoozeCount ?? 0,
        timerStartedAt: result.nextTask.timerStartedAt,
        timerAccumulatedSeconds: result.nextTask.timerAccumulatedSeconds,
        updatedAt: now,
      })
      .where(and(eq(tasks.userId, userId), eq(tasks.id, task.id)))
  }

  // A full completion takes the task out of the active list (deleted or
  // rescheduled to a later occurrence) — drop the Focus View pointer if it
  // was aimed here, unless the caller asked to keep a surviving repeating
  // row selected (a one-off's delete clears the pointer via the FK anyway).
  if (!(keepSelection && result.nextTask !== null)) {
    await clearSelectionIfTx(tx, userId, task.id, now)
  }
  // The pause-at-target path (keepSelection) is a pause: the clock stops,
  // even when a one-off's delete clears the pointer — its callers never
  // settle the clock. Otherwise the caller settles it (settleClockTx).
  const left = keepSelection
    ? false
    : await settleLeaveTx(tx, userId, task.id, leave, now)
  // Completion leaves Jump Back In — except a fixed repeating task: its
  // completion just closes a chunk of ongoing work (CONTEXT.md) — unless
  // that was its last chunk (Repeat until ended the series).
  if (!staysInJumpBackOnComplete(task) || result.nextTask === null) {
    await dropRecentTx(tx, userId, task.id)
  }
  return {
    advanced: true,
    historyId: inserted[0]?.id ?? null,
    left,
    deleted: result.nextTask === null,
  }
}

// autoComplete false: a stop that must never complete (undo re-selecting a task) or a client predating server-side auto-complete.
export type StopTimerOpts = { tzOffsetMin: number; autoComplete?: boolean }

export type AutoCompletion = {
  taskId: string
  historyId: string
  title: string
  // The completion removed the row (one-off, or a series that ended).
  // Optional for clients reading an older server's response.
  deleted?: boolean
}

// Every timer stop that may auto-complete (Pause, Return, switching task) goes through here.
export async function stopTimerTx(
  tx: Conn,
  userId: string,
  timer: Task,
  now: Date,
  { tzOffsetMin, autoComplete = true }: StopTimerOpts,
): Promise<AutoCompletion | null> {
  if (!timer.timerStartedAt) return null
  if (autoComplete && completesWhenStopped(timer, now)) {
    const { historyId, deleted } = await completeTaskTx(
      tx,
      userId,
      timer.id,
      now,
      tzOffsetMin,
      {
        keepSelection: true,
      },
    )
    if (historyId) {
      return { taskId: timer.id, historyId, title: timer.title, deleted }
    }
  }
  await pauseTimerTx(tx, userId, timer.id, now)
  return null
}

// Progress rollover after a completion; a failure must not undo the committed completion.
export async function finalizeProgressSafely(
  userId: string,
  tzOffsetMin: number,
): Promise<void> {
  try {
    await finalizeTodayProgress(userId, tzOffsetMin)
  } catch (err) {
    console.error('finalizeTodayProgress failed after a completion', err)
  }
}
