import { and, eq, isNotNull, ne } from 'drizzle-orm'

import { tasks, userState } from '@dtn/shared/schema'
import { isSnoozed } from '@dtn/shared/task-sorting'
import { ceilTaskTime } from '@dtn/shared/timer-utils'
import { db } from '../../db'
import { applyBetweenActionTx, takeBetweenTx } from './between'
import { finalizeProgressSafely, stopTimerTx } from './completion'
import { syncLockScreenSoon } from './lockscreen'
import { setSelectionTx } from './selection'
import {
  currentTimerSeconds,
  loadTask,
  resolveTimerTarget,
  setClockPausedTx,
} from './timer-core'
import type { AutoCompletion, StopTimerOpts } from './completion'
import type { Conn } from './timer-core'
import type { BetweenAction, BetweenState } from '@dtn/shared/between'
import type { Task } from '@dtn/shared/schema'

export type TimerAction = (
  | { kind: 'start' }
  | { kind: 'pause' }
  | { kind: 'add'; seconds: number }
  | { kind: 'reset' }
) & { at?: string }

export type TimerResult = Task & { autoCompleted?: AutoCompletion }

export {
  clockRunningForTx,
  currentTimerSeconds,
  settleClockTx,
  withoutClock,
  pauseOtherRunningTimers,
  pauseTimerTx,
} from './timer-core'

// The Between Time widget's controls (pause/resume, ± adjust, Clear).
export async function applyBetweenAction(
  userId: string,
  action: BetweenAction,
): Promise<BetweenState> {
  const result = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ selectedTaskId: userState.selectedTaskId })
      .from(userState)
      .where(eq(userState.userId, userId))
      .limit(1)
    const serverNow = new Date()
    const at = action.at
      ? new Date(Math.min(new Date(action.at).getTime(), serverNow.getTime()))
      : serverNow
    const next = await applyBetweenActionTx(
      tx,
      userId,
      action,
      rows[0]?.selectedTaskId ?? null,
      at,
    )
    return {
      startedAt: next.betweenStartedAt,
      accumulatedSeconds: next.betweenAccumulatedSeconds,
    }
  })
  syncLockScreenSoon(userId)
  return result
}

export async function applyTimerAction(
  userId: string,
  id: string,
  action: TimerAction,
  stop: StopTimerOpts = { tzOffsetMin: 0 },
): Promise<TimerResult> {
  const result = await db.transaction((tx) =>
    applyTimerActionTx(tx, userId, id, action, stop),
  )
  if (result.autoCompleted) {
    await finalizeProgressSafely(userId, stop.tzOffsetMin)
  }
  // In the shared lib, not the routes, so BOTH entry points — the web
  // app's server-fns and the mobile REST routes — mirror the change onto
  // the Lock Screen Timer.
  syncLockScreenSoon(userId)
  return result
}

// The transactional body of applyTimerAction, for callers that must commit a
// timer change atomically with their own writes (the Done/Snooze auto-flow).
// The caller finalizes progress after an auto-complete and syncs the Lock
// Screen Timer.
export async function applyTimerActionTx(
  tx: Conn,
  userId: string,
  id: string,
  action: TimerAction,
  stop: StopTimerOpts = { tzOffsetMin: 0 },
): Promise<TimerResult> {
  const target = await resolveTimerTarget(tx, userId, id)
  const serverNow = new Date()
  // Clamp client-stamped `at` to server-now so a clock-skewed device can't inflate elapsed time or jump past the stale guard.
  const at = action.at
    ? new Date(Math.min(new Date(action.at).getTime(), serverNow.getTime()))
    : null
  if (at && at.getTime() < target.updatedAt.getTime()) {
    return ceilTaskTime(target)
  }
  const now = at ?? serverNow

  let nextStartedAt: Date | null = target.timerStartedAt
  let nextAccumulated = target.timerAccumulatedSeconds
  // Starting a timer means "I'm working on this now", so it pulls a snoozed
  // task back into the active list — whether snoozed at the task level or
  // because every incomplete subtask is snoozed. Mirrors unsnoozeTask:
  // clear the task snooze and any snoozed subtasks.
  let wakeFields: { snooze: null; subtasks: Task['subtasks'] } | object = {}
  let autoCompleted: AutoCompletion | null = null

  switch (action.kind) {
    case 'start':
      // Idempotent: if already running, leave the existing start time
      // alone so we don't accidentally rebase elapsed seconds.
      if (!target.timerStartedAt) {
        // One timer at a time; stopping the one left may auto-complete it, as Pause or Return would.
        const others = await tx
          .select()
          .from(tasks)
          .where(
            and(
              eq(tasks.userId, userId),
              ne(tasks.id, target.id),
              isNotNull(tasks.timerStartedAt),
            ),
          )
        for (const other of others) {
          autoCompleted =
            (await stopTimerTx(tx, userId, other, now, stop)) ?? autoCompleted
        }
        nextStartedAt = now
      }
      // Selecting takes all of Between Time onto this task's timer
      // (ADR-0009) — the time spent deciding is part of the work.
      nextAccumulated += await takeBetweenTx(tx, userId, now)
      // Starting a timer *is* selecting the task. Store the id the user
      // acted on (a child, not the resolved keeper) so the Focus View
      // shows what they picked. Committed with the timer in one tx.
      await setSelectionTx(tx, userId, id, now)
      // An explicit Start ends any loan to an open editor (clock keeper),
      // and any Pause.
      await tx
        .update(userState)
        .set({ lentTaskId: null, clockPausedAt: null })
        .where(eq(userState.userId, userId))
      if (isSnoozed(target)) {
        wakeFields = {
          snooze: null,
          subtasks: target.subtasks.map((s) =>
            s.snooze ? { ...s, snooze: undefined } : s,
          ),
        }
      }
      break
    case 'pause': {
      // Idempotent when already paused; at the target the stop completes.
      const done = await stopTimerTx(tx, userId, target, now, stop)
      // The Pause holds until the user acts (ADR-0009): the clock keeper
      // won't resume it on a mere tap or key press.
      await setClockPausedTx(tx, userId, now)
      const after = await loadTask(tx, userId, target.id)
      const row = after ?? {
        ...target,
        timerStartedAt: null,
        timerAccumulatedSeconds: currentTimerSeconds(target, now),
      }
      return done
        ? { ...ceilTaskTime(row), autoCompleted: done }
        : ceilTaskTime(row)
    }
    case 'add': {
      // Signed delta. Floor the total at 0 so a user can't underflow
      // by subtracting more than the bank holds.
      const current = currentTimerSeconds(target, now)
      const next = Math.max(0, current + action.seconds)
      if (target.timerStartedAt) {
        // Keep running but rebase: the new accumulated is `next` and
        // start time is now (so elapsed since "now" is 0).
        nextAccumulated = next
        nextStartedAt = now
      } else {
        nextAccumulated = next
        nextStartedAt = null
      }
      break
    }
    case 'reset':
      nextAccumulated = 0
      nextStartedAt = null
      break
  }

  const [updated] = await tx
    .update(tasks)
    .set({
      timerStartedAt: nextStartedAt,
      timerAccumulatedSeconds: nextAccumulated,
      updatedAt: now,
      ...wakeFields,
    })
    .where(and(eq(tasks.userId, userId), eq(tasks.id, target.id)))
    .returning()

  return autoCompleted
    ? { ...ceilTaskTime(updated), autoCompleted }
    : ceilTaskTime(updated)
}
