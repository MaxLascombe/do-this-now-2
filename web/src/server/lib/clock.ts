import { and, eq, isNotNull } from 'drizzle-orm'

import { planClock } from '@dtn/shared/clock'
import { tasks, userState } from '@dtn/shared/schema'
import { db } from '../../db'
import { takeBetweenTx } from './between'
import { syncLockScreenSoon } from './lockscreen'
import { getSelection } from './selection'
import { loadTask, pauseTimerTx, settleClockTx } from './timer-core'
import type { Selection } from './selection'

// The clock keeper's server half (ADR-0009, "a clock runs while you use the
// app"). The app calls this on any interaction with no clock running, and
// whenever the open editor changes; `planClock` (shared with the client's
// optimistic prediction) decides which clock should run, and this applies it
// in one transaction:
// - give back a clock lent to an editor that is no longer open (its timer
//   pauses — a plain pause: closing an editor never completes a task);
// - never switch away from a running task timer;
// - lend the clock to the task being edited (its timer runs, not Selected,
//   taking all of Between Time);
// - otherwise settleClockTx: the Selected Task resumes, or Between Time runs.
export async function keepClock(
  userId: string,
  editingTaskId: string | null,
  tzOffsetMin = 0,
): Promise<Selection> {
  await db.transaction(async (tx) => {
    const now = new Date()
    await tx
      .insert(userState)
      .values({ userId, updatedAt: now })
      .onConflictDoNothing({ target: userState.userId })
    const [state] = await tx
      .select({
        selectedTaskId: userState.selectedTaskId,
        lentTaskId: userState.lentTaskId,
        betweenStartedAt: userState.betweenStartedAt,
        clockPausedAt: userState.clockPausedAt,
      })
      .from(userState)
      .where(eq(userState.userId, userId))
      .for('update')
    const running = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.userId, userId), isNotNull(tasks.timerStartedAt)))
    // A stale or foreign editing id is no editor at all.
    const editing =
      editingTaskId && (await loadTask(tx, userId, editingTaskId))
        ? editingTaskId
        : null
    // Resolve Child→Keeper for every id the plan may look at.
    const timerIds = new Map<string, string>()
    for (const id of [state.lentTaskId, editing, state.selectedTaskId]) {
      if (!id || timerIds.has(id)) continue
      const t = await loadTask(tx, userId, id)
      timerIds.set(id, t?.timekeeperId ?? id)
    }
    const plan = planClock({
      selectedTaskId: state.selectedTaskId,
      lentTaskId: state.lentTaskId,
      editingTaskId: editing,
      betweenRunning: state.betweenStartedAt !== null,
      paused: state.clockPausedAt !== null,
      runningTimerIds: running.map((r) => r.id),
      timerIdOf: (id) => timerIds.get(id) ?? id,
    })

    if (plan.returnLent && state.lentTaskId) {
      if (await loadTask(tx, userId, state.lentTaskId)) {
        await pauseTimerTx(tx, userId, state.lentTaskId, now)
      }
      await tx
        .update(userState)
        .set({ lentTaskId: null, updatedAt: now })
        .where(eq(userState.userId, userId))
    }

    switch (plan.then.kind) {
      case 'none':
        return
      case 'lend': {
        const taskId = plan.then.taskId
        const timerId = timerIds.get(taskId) ?? taskId
        const target = await loadTask(tx, userId, timerId)
        if (!target) return
        // All of Between Time moves to the edited task, as a Start would.
        const taken = await takeBetweenTx(tx, userId, now)
        await tx
          .update(tasks)
          .set({
            timerStartedAt: target.timerStartedAt ?? now,
            timerAccumulatedSeconds: target.timerAccumulatedSeconds + taken,
            updatedAt: now,
          })
          .where(and(eq(tasks.userId, userId), eq(tasks.id, timerId)))
        await tx
          .update(userState)
          .set({ lentTaskId: taskId, updatedAt: now })
          .where(eq(userState.userId, userId))
        return
      }
      case 'resume':
      case 'between':
        await settleClockTx(tx, userId, now)
        return
    }
  })
  syncLockScreenSoon(userId)
  return getSelection(userId, tzOffsetMin)
}
