import { and, eq, isNotNull, ne } from 'drizzle-orm'

import { tasks, userState } from '@dtn/shared/schema'
import { addToBetweenTx } from './between'
import type { db } from '../../db'
import type { Task } from '@dtn/shared/schema'

// Low-level timer row operations, free of completion policy so completion.ts
// can build on them without an import cycle back through timer.ts.

// Compute the live elapsed seconds for a task. Encapsulated here so the
// server applies the same math as the client UI: when running, the value
// keeps ticking from `timerStartedAt`; when paused, it's whatever's been
// banked in `timerAccumulatedSeconds`.
export function currentTimerSeconds(task: Task, now: Date): number {
  if (task.timerStartedAt) {
    const elapsed = (now.getTime() - task.timerStartedAt.getTime()) / 1000
    return Math.max(0, task.timerAccumulatedSeconds + elapsed)
  }
  return task.timerAccumulatedSeconds
}

export type Conn =
  | typeof db
  | Parameters<Parameters<typeof db.transaction>[0]>[0]

export async function loadTask(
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

// 0-time-frame children don't have their own timer; their time is tracked
// on the keeper. Resolve to the effective task (the one whose row actually
// holds the timer state) so the caller — and the API surface — doesn't
// have to care about the indirection.
export async function resolveTimerTarget(
  conn: Conn,
  userId: string,
  id: string,
): Promise<Task> {
  const task = await loadTask(conn, userId, id)
  if (!task) throw new Error('Task not found')
  if (task.timekeeperId) {
    const keeper = await loadTask(conn, userId, task.timekeeperId)
    if (!keeper) {
      // Keeper FK is RESTRICT-on-delete, so this shouldn't happen except
      // mid-migration. Surface explicitly rather than silently fall back.
      throw new Error('Timekeeper missing (data corruption?)')
    }
    return keeper
  }
  return task
}

// Pause any other timers currently running for this user, banking their
// elapsed time. Runs on the caller's transaction so a failure aborts the
// enclosing start.
export async function pauseOtherRunningTimers(
  conn: Conn,
  userId: string,
  exceptId: string | null,
  now: Date,
): Promise<void> {
  const running = await conn
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.userId, userId),
        exceptId ? ne(tasks.id, exceptId) : undefined,
        isNotNull(tasks.timerStartedAt),
      ),
    )
  for (const other of running) {
    const elapsed = (now.getTime() - other.timerStartedAt!.getTime()) / 1000
    await conn
      .update(tasks)
      .set({
        timerStartedAt: null,
        timerAccumulatedSeconds: Math.max(
          0,
          other.timerAccumulatedSeconds + elapsed,
        ),
        updatedAt: now,
      })
      .where(and(eq(tasks.userId, userId), eq(tasks.id, other.id)))
  }
}

// Pause a single task's timer (resolving child→keeper), banking elapsed
// time. Runs on the caller's connection so it can commit atomically with
// the surrounding work (e.g. clearing the selection in one transaction).
// No-op when the timer is already paused.
export async function pauseTimerTx(
  conn: Conn,
  userId: string,
  id: string,
  now: Date,
): Promise<void> {
  const target = await resolveTimerTarget(conn, userId, id)
  if (!target.timerStartedAt) return
  const elapsed = (now.getTime() - target.timerStartedAt.getTime()) / 1000
  await conn
    .update(tasks)
    .set({
      timerStartedAt: null,
      timerAccumulatedSeconds: Math.max(
        0,
        target.timerAccumulatedSeconds + elapsed,
      ),
      updatedAt: now,
    })
    .where(and(eq(tasks.userId, userId), eq(tasks.id, target.id)))
}

// Is the clock running for `id` — its resolved (Child→Keeper) timer? False
// when the task is gone. Read before an action that may unselect it, to
// decide whether the clock carries on as Between Time (ADR-0009).
export async function clockRunningForTx(
  conn: Conn,
  userId: string,
  id: string,
): Promise<boolean> {
  const task = await loadTask(conn, userId, id)
  if (!task) return false
  const target = task.timekeeperId
    ? await loadTask(conn, userId, task.timekeeperId)
    : task
  return target?.timerStartedAt != null
}

// The one place the clock-keeps-running rule lands on the server (ADR-0009):
// every action that changes task state calls it last, inside its
// transaction. A task action shows the user is back, so a clock runs:
// - a task Selected → its (Child→Keeper) timer runs, resumed if paused;
// - nothing Selected → any task timer still running is banked (only the
//   Selected Task may run) and Between Time runs, resuming a paused bank.
// A clock already running is never restarted. `seconds` seeds Between Time
// (a deleted Selected Task's banked time). Pausing a timer, or Between Time
// itself, never comes through here, so a Pause holds until the next action.
export async function settleClockTx(
  conn: Conn,
  userId: string,
  now: Date,
  { seconds = 0 }: { seconds?: number } = {},
): Promise<void> {
  const state = await conn
    .select({ selectedTaskId: userState.selectedTaskId })
    .from(userState)
    .where(eq(userState.userId, userId))
    .for('update')
  const selectedId = state.at(0)?.selectedTaskId ?? null
  if (selectedId) {
    const timer = await resolveTimerTarget(conn, userId, selectedId)
    if (!timer.timerStartedAt) {
      await pauseOtherRunningTimers(conn, userId, timer.id, now)
      await conn
        .update(tasks)
        .set({ timerStartedAt: now, updatedAt: now })
        .where(and(eq(tasks.userId, userId), eq(tasks.id, timer.id)))
    }
  } else {
    await pauseOtherRunningTimers(conn, userId, null, now)
  }
  await addToBetweenTx(conn, userId, seconds, !selectedId, now)
}
