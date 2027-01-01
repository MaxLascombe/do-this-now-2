import { and, eq, gte, lt, sql } from 'drizzle-orm'

import { history, taskEvents, tasks, userState } from '@dtn/shared/schema'
import { linkOf } from '@dtn/shared/goals'
import { isSnoozed } from '@dtn/shared/task-sorting'
import { snoozeTaskTransition } from '@dtn/shared/task-transitions'
import { HOUR_MS } from '@dtn/shared/time'
import { db } from '../../db'
import { syncLockScreenSoon } from './lockscreen'
import { goalExists } from './goals'
import {
  TaskNotFoundError,
  completeTaskTx,
  finalizeProgressSafely,
  leaveCtxTx,
  settleLeaveTx,
  stopTimerTx,
} from './completion'
import { finalizeTodayProgress } from './progress'
import {
  clearSelectionIfTx,
  getSelection,
  lockSelectedIdTx,
  setSelectionTx,
} from './selection'
import { listTopTasks } from './tasks'
import { applyTimerAction, applyTimerActionTx } from './timer'
import {
  currentTimerSeconds,
  loadTask,
  resolveTimerTarget,
  settleClockTx,
} from './timer-core'
import type { Conn } from './timer-core'
import type { Selection } from './selection'
import type { AutoCompletion, StopTimerOpts } from './completion'
import type { Task } from '@dtn/shared/schema'

export { TaskNotFoundError }

// Auto-flow (ADR-0005, moved server-side by ADR-0009): select the first Top
// Task as ranked AFTER the action's writes — so a repeating task that still
// ranks first is picked again — and start its timer, which also takes any
// Between Time. Null when the list is empty (the clock stays Between Time).
//
// Runs inside the Done/Snooze transaction. Committing the flow separately
// left a window in which the leaving task's clock was paused (its Keeper
// banked, Between Time running) and nothing was selected — a poll landing
// there showed the timer stopped until the flow committed. In one
// transaction every reader sees the clock running, before or after.
async function flowToNextTopTaskTx(
  tx: Conn,
  userId: string,
  tzOffsetMin: number,
): Promise<string | null> {
  const top = await listTopTasks(userId, tzOffsetMin, tx)
  const next = top.find((t) => !isSnoozed(t))
  if (!next) return null
  await applyTimerActionTx(
    tx,
    userId,
    next.id,
    { kind: 'start' },
    { tzOffsetMin },
  )
  return next.id
}

export async function completeTask(
  userId: string,
  id: string,
  tzOffsetMin: number,
  countMeasurement: boolean = true,
  // Kept for clients that still auto-complete client-side after a pause; new ones rely on stopTimerTx.
  keepSelection: boolean = false,
  // Explicit Done in the Focus View: hand selection to the next Top Task
  // when the task leaves it (a full completion, or a step Done that snoozes
  // the task away). A step Done that keeps the task active never flows.
  flow: boolean = false,
): Promise<{
  advanced: boolean
  historyId: string | null
  flowedToId: string | null
}> {
  // The history insert + task update/delete must be atomic — without a
  // transaction, a double-tap on "Done" can race: two history rows for
  // the same completion, or insert succeeds and the follow-up update is
  // lost.
  // The flow commits with the completion (see flowToNextTopTaskTx).
  const result = await db.transaction(async (tx) => {
    const done = await completeTaskTx(tx, userId, id, new Date(), tzOffsetMin, {
      countMeasurement,
      keepSelection,
    })
    // `left`: the task lost its selection — a full completion, or a step
    // Done that left only snoozed subtasks (the task is snoozed away, so it
    // flows like a whole-task Snooze would).
    const flowedToId =
      flow && done.left
        ? await flowToNextTopTaskTx(tx, userId, tzOffsetMin)
        : null
    // Nothing flowed to and no task running: the clock carries on as
    // Between Time. keepSelection is a pause-at-target, which stops it.
    if (!keepSelection) {
      await settleClockTx(tx, userId, new Date(), { leaving: [id] })
    }
    return { advanced: done.advanced, historyId: done.historyId, flowedToId }
  })

  // Persist tomorrow's streak/lives rollover now that `done` has changed.
  // Was previously done inside getProgressToday on every GET — moved here
  // so REST GETs stay side-effect-free. Errors don't roll back the
  // completion: a failed rollover write just means the GET next refresh
  // will see the recomputed (correct) values and the persist will be
  // re-attempted on the next completion.
  try {
    await finalizeTodayProgress(userId, tzOffsetMin)
  } catch (err) {
    console.error('finalizeTodayProgress failed after completeTask', err)
  }

  // Lib-level so both the web server-fns and the mobile REST routes
  // mirror the change onto the Lock Screen Timer.
  syncLockScreenSoon(userId)
  return result
}

// Reverse a completion (the global undo stack's inverse of Done): restore
// the task from its history snapshot — paused, with the recorded time back
// on the clock — delete the completion's history row(s), and re-finalize
// today's progress. Restoring the snapshot also reverts a fluid task's EMA
// and measurement count, since both were captured pre-completion. Legacy
// snapshots may predate newer columns, hence the ?? defaults.
export async function uncompleteTask(
  userId: string,
  historyId: string,
  tzOffsetMin: number,
  // Undo of a flowed Done (ADR-0009): re-select the task with its clock
  // running, pausing whatever the flow had selected.
  reselect: boolean = false,
): Promise<Task> {
  const restoredId = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(history)
      .where(and(eq(history.userId, userId), eq(history.id, historyId)))
      .limit(1)
    const row = rows[0]
    if (!row) throw new TaskNotFoundError('Completion not found')
    const snap = row.taskSnapshot
    const now = new Date()
    const values = {
      id: snap.id,
      userId,
      title: snap.title,
      emoji: snap.emoji ?? '📝',
      due: snap.due,
      dueTime: snap.dueTime ?? null,
      strictDeadline: snap.strictDeadline ?? false,
      canDoEarly: snap.canDoEarly ?? true,
      repeat: snap.repeat ?? 'No Repeat',
      repeatInterval: snap.repeatInterval ?? 1,
      repeatUnit: snap.repeatUnit ?? 'day',
      repeatWeekdays:
        snap.repeatWeekdays ??
        ([false, false, false, false, false, false, false] as const),
      timeFrame: snap.timeFrame ?? 0,
      timekeeperId: snap.timekeeperId ?? null,
      timeframeType: snap.timeframeType ?? 'fixed',
      rolling: snap.rolling ?? false,
      repeatUntil: snap.repeatUntil ?? null,
      timerStartedAt: null,
      timerAccumulatedSeconds:
        row.actualSeconds ?? snap.timerAccumulatedSeconds ?? 0,
      measurementCount: snap.measurementCount ?? 0,
      snooze: snap.snooze ?? null,
      snoozeCount: snap.snoozeCount ?? 0,
      subtasks: snap.subtasks ?? [],
      updatedAt: now,
    }
    // The link only matters when the row is gone: a surviving repeating task
    // keeps its current one, which may be newer than the snapshot.
    const link = linkOf(snap)
    if (link.goalId && !(await goalExists(tx, userId, link.goalId)))
      link.goalId = null
    await tx
      .insert(tasks)
      .values({ ...values, ...link })
      .onConflictDoUpdate({ target: tasks.id, set: values })
    // A repeating-fixed completion may have written N sibling rows in one
    // batch (same instant, same snapshot) — undo removes the whole batch.
    await tx
      .delete(history)
      .where(
        and(
          eq(history.userId, userId),
          eq(history.completedAt, row.completedAt),
        ),
      )
    // A plain undo is a task action like any other; a reselecting one
    // starts the task below, which takes Between Time anyway.
    if (!reselect) await settleClockTx(tx, userId, now)
    return snap.id
  })

  try {
    await finalizeTodayProgress(userId, tzOffsetMin)
  } catch (err) {
    console.error('finalizeTodayProgress failed after uncompleteTask', err)
  }
  if (reselect) {
    // Undo puts things back; pausing the flowed-to task must not complete it.
    await applyTimerAction(
      userId,
      restoredId,
      { kind: 'start' },
      { tzOffsetMin, autoComplete: false },
    )
  }
  syncLockScreenSoon(userId)

  const restored = await loadTask(db, userId, restoredId)
  if (!restored) throw new TaskNotFoundError('Task not found after undo')
  return restored
}

export async function snoozeTask(
  userId: string,
  id: string,
  allSubtasks: boolean = false,
  // Snooze in the Focus View while the timer runs flows to the next Top
  // Task, like Done (ADR-0009). tzOffsetMin ranks that next task.
  flow?: { tzOffsetMin: number },
): Promise<{ scope: 'subtask' | 'task'; flowedToId: string | null }> {
  // Load-then-update sequence — wrap in a transaction so two concurrent
  // snoozes on the same task (e.g. a fast double-tap) can't read the same
  // baseline and clobber each other's subtask write. Same exposure that
  // motivated wrapping completeTask in a tx.
  const result = await db.transaction(async (tx) => {
    const leave = await leaveCtxTx(tx, userId, id)
    const task = await loadTask(tx, userId, id)
    if (!task) throw new TaskNotFoundError('Task not found')

    await tx
      .insert(taskEvents)
      .values({ userId, taskId: task.id, kind: 'snoozed' })

    const now = new Date()
    const transition = snoozeTaskTransition(task, allSubtasks, now)

    // When the snooze takes the whole task out of the active list — whether
    // the top-level snooze is set or the last actionable subtask just got
    // snoozed — bank a running timer so its time doesn't keep climbing while
    // the task is away. No-op when already paused.
    const timerFields =
      task.timerStartedAt && isSnoozed(transition.nextTask)
        ? {
            timerStartedAt: null,
            timerAccumulatedSeconds: currentTimerSeconds(task, now),
          }
        : {}

    if (transition.scope === 'subtask') {
      await tx
        .update(tasks)
        .set({
          subtasks: transition.nextTask.subtasks,
          // No snoozeCount bump: a subtask snooze (including the Focus View's
          // "snooze this step and flow on") isn't a snooze of the task.
          updatedAt: transition.nextTask.updatedAt,
          ...timerFields,
        })
        .where(and(eq(tasks.userId, userId), eq(tasks.id, task.id)))
    } else {
      await tx
        .update(tasks)
        .set({
          snooze: transition.nextTask.snooze,
          snoozeCount: sql`${tasks.snoozeCount} + 1`,
          updatedAt: transition.nextTask.updatedAt,
          ...timerFields,
        })
        .where(and(eq(tasks.userId, userId), eq(tasks.id, task.id)))
    }

    // When the snooze pushes the whole task out of the active list, it also
    // leaves the Focus View — clear the pointer if it was aimed here. A lone
    // subtask snooze that keeps the task active leaves the selection intact.
    if (isSnoozed(transition.nextTask)) {
      await clearSelectionIfTx(tx, userId, task.id, now)
      // Jump Back In keeps the task: it's hidden while snoozed (filtered at
      // read time) and comes back on its own once the snooze ends.
    }
    const left = await settleLeaveTx(tx, userId, task.id, leave, now)

    // The flow commits with the snooze (see flowToNextTopTaskTx).
    const flowedToId =
      flow && left && leave.clockRunning
        ? await flowToNextTopTaskTx(tx, userId, flow.tzOffsetMin)
        : null
    await settleClockTx(tx, userId, now, { leaving: [id] })
    return { scope: transition.scope, flowedToId }
  })
  syncLockScreenSoon(userId)
  return result
}

// Bring a snoozed task fully back to the active list: clear the top-level
// snooze and any snoozed subtasks. The inverse of snoozeTask, used both for
// the explicit "Wake" action and to undo an accidental snooze.
export async function unsnoozeTask(
  userId: string,
  id: string,
  // Undo of a flowed Snooze (ADR-0009): re-select it, clock running.
  reselect: boolean = false,
  // Undo (not Wake): the snooze is taken back, so it stops counting.
  undo: boolean = false,
): Promise<Task> {
  const woken = await db.transaction(async (tx) => {
    const task = await loadTask(tx, userId, id)
    if (!task) throw new TaskNotFoundError('Task not found')

    const subtasks = task.subtasks.map((s) =>
      s.snooze ? { ...s, snooze: undefined } : s,
    )
    const [row] = await tx
      .update(tasks)
      .set({
        snooze: null,
        subtasks,
        updatedAt: new Date(),
        // Only a whole-task snooze (top-level snooze set) was counted, so
        // only undoing one takes the count back down; undoing a subtask
        // snooze leaves it alone.
        ...(undo && task.snooze
          ? { snoozeCount: sql`greatest(${tasks.snoozeCount} - 1, 0)` }
          : {}),
      })
      .where(and(eq(tasks.userId, userId), eq(tasks.id, task.id)))
      .returning()
    // Wake is a task action; a reselecting undo starts the task below.
    if (!reselect) {
      await settleClockTx(tx, userId, new Date())
    }
    return row
  })
  if (!reselect) {
    syncLockScreenSoon(userId)
    return woken
  }
  // Undo puts things back; pausing the flowed-to task must not complete it.
  await applyTimerAction(
    userId,
    id,
    { kind: 'start' },
    { tzOffsetMin: 0, autoComplete: false },
  )
  return (await loadTask(db, userId, id)) ?? woken
}

// Whole-task snooze for a batch — backs "snooze this task and everything
// after it". Unlike snoozeTask this always pushes the whole task out (never
// just a subtask), banking any running timer. Unknown ids are skipped.
export async function snoozeManyTasks(
  userId: string,
  ids: Array<string>,
): Promise<{ count: number }> {
  if (ids.length === 0) return { count: 0 }
  const result = await db.transaction(async (tx) => {
    const now = new Date()
    const selected = await lockSelectedIdTx(tx, userId)
    const leave =
      selected && ids.includes(selected)
        ? await leaveCtxTx(tx, userId, selected)
        : null
    const snooze = new Date(now.getTime() + HOUR_MS).toISOString()
    let count = 0
    for (const id of ids) {
      const task = await loadTask(tx, userId, id)
      if (!task) continue
      await tx
        .insert(taskEvents)
        .values({ userId, taskId: task.id, kind: 'snoozed' })
      const timerFields = task.timerStartedAt
        ? {
            timerStartedAt: null,
            timerAccumulatedSeconds: currentTimerSeconds(task, now),
          }
        : {}
      await tx
        .update(tasks)
        .set({
          snooze,
          snoozeCount: sql`${tasks.snoozeCount} + 1`,
          updatedAt: now,
          ...timerFields,
        })
        .where(and(eq(tasks.userId, userId), eq(tasks.id, task.id)))
      // Snoozing unselects (glossary rule) — the single-task snooze path
      // already does this; without it a batch snooze left the Focus View
      // and the Lock Screen Timer pointing at a snoozed task.
      await clearSelectionIfTx(tx, userId, task.id, now)
      count++
    }
    if (selected && leave) await settleLeaveTx(tx, userId, selected, leave, now)
    await settleClockTx(tx, userId, now, { leaving: ids })
    return { count }
  })
  syncLockScreenSoon(userId)
  return result
}

export async function getHistory(
  userId: string,
  date: string,
  tzOffsetMin: number,
) {
  const [year, month, day] = date.split('-').map((s) => parseInt(s))
  // Bracket the user's local day in UTC.
  const startMs = Date.UTC(year, month - 1, day) + tzOffsetMin * 60000
  const start = new Date(startMs)
  const end = new Date(startMs + 24 * 60 * 60 * 1000)
  return db
    .select()
    .from(history)
    .where(
      and(
        eq(history.userId, userId),
        gte(history.completedAt, start),
        lt(history.completedAt, end),
      ),
    )
}

// Return / unselect: the user is stepping off the Selected Task. Pause its
// timer (banking elapsed time) so the invariant "only the Selected Task may
// run" holds — a running clock continuing as Between Time — then clear the
// pointer — all in one transaction. Locking the
// user_state row up front (FOR UPDATE) makes a concurrent `start` on another
// device (which upserts the same row) queue behind us, so a Return can't
// silently clobber a selection made in the gap between reading and clearing.
// Idempotent when nothing is selected.
export async function unselect(
  userId: string,
  stop: StopTimerOpts = { tzOffsetMin: 0 },
): Promise<Selection & { autoCompleted?: AutoCompletion }> {
  const autoCompleted = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ selectedTaskId: userState.selectedTaskId })
      .from(userState)
      .where(eq(userState.userId, userId))
      .for('update')
    const selectedTaskId = rows[0]?.selectedTaskId ?? null
    if (!selectedTaskId) return null

    const now = new Date()
    // Return never stops the clock (ADR-0009): a running timer is banked
    // on its task and the clock carries on as Between Time. Leaving a
    // paused task starts it too (settleClockTx).
    const timer = await resolveTimerTarget(tx, userId, selectedTaskId)
    const done = await stopTimerTx(tx, userId, timer, now, stop)
    await setSelectionTx(tx, userId, null, now)
    await settleClockTx(tx, userId, now)
    return done
  })
  if (autoCompleted) await finalizeProgressSafely(userId, stop.tzOffsetMin)
  syncLockScreenSoon(userId)
  // Echo the full state (Jump Back In included) so the client cache stays whole.
  const selection = await getSelection(userId, stop.tzOffsetMin)
  return autoCompleted ? { ...selection, autoCompleted } : selection
}
