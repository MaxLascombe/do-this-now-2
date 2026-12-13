import { and, eq, gte, lt } from 'drizzle-orm'

import { staysInJumpBackOnComplete } from '@dtn/shared/jump-back'
import { history, taskEvents, tasks, userState } from '@dtn/shared/schema'
import { isSnoozed } from '@dtn/shared/task-sorting'
import {
  applyFullCompletion,
  completeTaskTransition,
  snoozeTaskTransition,
} from '@dtn/shared/task-transitions'
import { getUserToday } from '@dtn/shared/helpers'
import { HOUR_MS } from '@dtn/shared/time'
import { db } from '../../db'
import { syncLockScreenSoon } from './lockscreen'
import { finalizeTodayProgress } from './progress'
import {
  clearSelectionIfTx,
  dropRecentTx,
  getSelection,
  setSelectionTx,
  type Selection,
} from './selection'
import { currentTimerSeconds, pauseTimerTx } from './timer'
import type { Task } from '@dtn/shared/schema'

// Thrown when an action targets a task id that doesn't exist (e.g. a stale
// client acting on a task deleted elsewhere). REST routes map it to 404.
export class TaskNotFoundError extends Error {}

// `loadTask` accepts either the top-level `db` or a `tx` handle so the
// caller can run it inside a transaction. The transaction param type is
// inferred from db.transaction's callback signature.
type Conn = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

async function loadTask(
  conn: Conn,
  userId: string,
  id: string,
): Promise<Task | null> {
  const rows = await conn
    .select()
    .from(tasks)
    .where(and(eq(tasks.userId, userId), eq(tasks.id, id)))
    .limit(1)
  return rows[0] ?? null
}

export async function completeTask(
  userId: string,
  id: string,
  tzOffsetMin: number,
  countMeasurement: boolean = true,
  // Pause-at-target auto-complete of a repeating task passes true: the row
  // survives (advanced in place), so the Selected Task stays selected —
  // pausing never unselects (CONTEXT.md). Explicit Done keeps the default.
  keepSelection: boolean = false,
): Promise<{ advanced: boolean; historyId: string | null }> {
  // The history insert + task update/delete must be atomic — without a
  // transaction, a double-tap on "Done" can race: two history rows for
  // the same completion, or insert succeeds and the follow-up update is
  // lost.
  const completionResult = await db.transaction(async (tx) => {
    const task = await loadTask(tx, userId, id)
    if (!task) throw new TaskNotFoundError('Task not found')

    const now = new Date()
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
      // unless completing this subtask snoozed the whole task away, in which
      // case it leaves the active list and should be deselected.
      if (isSnoozed(transition.nextTask)) {
        await clearSelectionIfTx(tx, userId, task.id, now)
        await dropRecentTx(tx, userId, task.id)
      }
      return { advanced: false, historyId: null }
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
      today,
    })

    // All N history rows share the same snapshot. Inserting in a single
    // .values([...]) call so Drizzle batches into one INSERT.
    const rows = Array.from({ length: result.completions }, () => ({
      userId,
      taskId: task.id,
      taskSnapshot: result.snapshot,
      actualSeconds: result.actualSecondsPerRow,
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
    // Completion leaves Jump Back In — except a fixed repeating task: its
    // completion just closes a chunk of ongoing work (CONTEXT.md).
    if (!staysInJumpBackOnComplete(task)) {
      await dropRecentTx(tx, userId, task.id)
    }
    return { advanced: true, historyId: inserted[0]?.id ?? null }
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
  return completionResult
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
      timerStartedAt: null,
      timerAccumulatedSeconds:
        row.actualSeconds ?? snap.timerAccumulatedSeconds ?? 0,
      measurementCount: snap.measurementCount ?? 0,
      snooze: snap.snooze ?? null,
      tags: snap.tags ?? [],
      subtasks: snap.subtasks ?? [],
      updatedAt: now,
    }
    await tx
      .insert(tasks)
      .values(values)
      .onConflictDoUpdate({ target: tasks.id, set: values })
    // A repeating-fixed completion may have written N sibling rows in one
    // batch (same instant, same snapshot) — undo removes the whole batch.
    await tx
      .delete(history)
      .where(
        and(eq(history.userId, userId), eq(history.completedAt, row.completedAt)),
      )
    return snap.id
  })

  try {
    await finalizeTodayProgress(userId, tzOffsetMin)
  } catch (err) {
    console.error('finalizeTodayProgress failed after uncompleteTask', err)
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
): Promise<{ scope: 'subtask' | 'task' }> {
  // Load-then-update sequence — wrap in a transaction so two concurrent
  // snoozes on the same task (e.g. a fast double-tap) can't read the same
  // baseline and clobber each other's subtask write. Same exposure that
  // motivated wrapping completeTask in a tx.
  const result = await db.transaction(async (tx) => {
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
          updatedAt: transition.nextTask.updatedAt,
          ...timerFields,
        })
        .where(and(eq(tasks.userId, userId), eq(tasks.id, task.id)))
    } else {
      await tx
        .update(tasks)
        .set({
          snooze: transition.nextTask.snooze,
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
      // Snoozing means "not now" — it leaves Jump Back In too, and only
      // returns once the task is selected again.
      await dropRecentTx(tx, userId, task.id)
    }

    return { scope: transition.scope }
  })
  syncLockScreenSoon(userId)
  return result
}

// Bring a snoozed task fully back to the active list: clear the top-level
// snooze and any snoozed subtasks. The inverse of snoozeTask, used both for
// the explicit "Wake" action and to undo an accidental snooze.
export async function unsnoozeTask(userId: string, id: string): Promise<Task> {
  return db.transaction(async (tx) => {
    const task = await loadTask(tx, userId, id)
    if (!task) throw new TaskNotFoundError('Task not found')

    const subtasks = task.subtasks.map((s) =>
      s.snooze ? { ...s, snooze: undefined } : s,
    )
    const [row] = await tx
      .update(tasks)
      .set({ snooze: null, subtasks, updatedAt: new Date() })
      .where(and(eq(tasks.userId, userId), eq(tasks.id, task.id)))
      .returning()
    return row
  })
}

// Whole-task snooze for a batch — backs "snooze this task and everything
// after it". Unlike snoozeTask this always pushes the whole task out (never
// just a subtask), banking any running timer. Unknown ids are skipped.
export async function snoozeManyTasks(
  userId: string,
  ids: string[],
): Promise<{ count: number }> {
  if (ids.length === 0) return { count: 0 }
  const result = await db.transaction(async (tx) => {
    const now = new Date()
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
        .set({ snooze, updatedAt: now, ...timerFields })
        .where(and(eq(tasks.userId, userId), eq(tasks.id, task.id)))
      // Snoozing unselects (glossary rule) — the single-task snooze path
      // already does this; without it a batch snooze left the Focus View
      // and the Lock Screen Timer pointing at a snoozed task.
      await clearSelectionIfTx(tx, userId, task.id, now)
      await dropRecentTx(tx, userId, task.id)
      count++
    }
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
// run" holds, then clear the pointer — all in one transaction. Locking the
// user_state row up front (FOR UPDATE) makes a concurrent `start` on another
// device (which upserts the same row) queue behind us, so a Return can't
// silently clobber a selection made in the gap between reading and clearing.
// Idempotent when nothing is selected.
export async function unselect(userId: string): Promise<Selection> {
  await db.transaction(async (tx) => {
    const rows = await tx
      .select({ selectedTaskId: userState.selectedTaskId })
      .from(userState)
      .where(eq(userState.userId, userId))
      .for('update')
    const selectedTaskId = rows[0]?.selectedTaskId ?? null
    if (!selectedTaskId) return

    const now = new Date()
    await pauseTimerTx(tx, userId, selectedTaskId, now)
    await setSelectionTx(tx, userId, null, now)
  })
  syncLockScreenSoon(userId)
  // Echo the full state (Jump Back In included) so the client cache stays whole.
  return getSelection(userId)
}
