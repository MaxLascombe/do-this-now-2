import { and, eq } from 'drizzle-orm'

import { tasks } from '@dtn/shared/schema'
import { db } from '../../db'
import { buildLockScreenState } from './lockscreen'
import { getSelection } from './selection'
import { keepClock } from './clock'
import { applyBetweenAction, applyTimerAction } from './timer'
import { completeTask } from './actions'
import { isCompletionGated } from '@dtn/shared/timer-utils'
import type { LockScreenState } from './lockscreen'
import type { Task } from '@dtn/shared/schema'

export type LockScreenTimerAction = {
  action: 'pause' | 'resume'
  at?: string
}

async function loadTask(userId: string, id: string): Promise<Task | null> {
  const rows = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.userId, userId), eq(tasks.id, id)))
    .limit(1)
  return rows[0] ?? null
}

// The widget's Pause/Resume, carrying the app's full timer semantics
// (ADR-0004): resume = the same start action the app issues (selection
// sticks to the acted-on id, server resolves Child→Keeper); pause on a
// fixed task at its target = completion, via the same applyTimerAction
// pause as the app. Returns the fresh state
// so the widget can update its own activity without waiting on the push.
export async function applyLockScreenTimerAction(
  userId: string,
  { action, at }: LockScreenTimerAction,
  tzOffsetMin: number,
): Promise<LockScreenState | null> {
  const { selectedTaskId: pointer, lentTaskId } = await getSelection(userId)
  // The control drives whichever task the face shows: a lent one first.
  const selectedTaskId = lentTaskId ?? pointer
  const selected = selectedTaskId
    ? await loadTask(userId, selectedTaskId)
    : null

  if (lentTaskId && action === 'resume') {
    // Resuming a lent clock keeps the loan (no Select): same path the app's
    // keeper takes with that editor open.
    await keepClock(userId, lentTaskId, tzOffsetMin)
  } else if (selected) {
    await applyTimerAction(
      userId,
      selected.id,
      { kind: action === 'resume' ? 'start' : 'pause', at },
      { tzOffsetMin },
    )
  } else {
    // Nothing Selected: the face is Between Time, and so is the control.
    await applyBetweenAction(userId, {
      kind: action === 'resume' ? 'start' : 'pause',
      at,
    })
  }

  // No explicit sync here: applyTimerAction fires it from
  // the lib layer like every other entry point.
  return buildLockScreenState(userId)
}

// Lock Screen Done: the same Done as the Focus View's, on whatever task the
// face shows (a lent one first). It completes the task (or its next step),
// and when the task leaves, flows to the next Top Task with its timer running
// — or carries on as Between Time when there's none (ADR-0005, ADR-0009).
// Refused (state returned unchanged) on the Between Time face, while the
// timer is paused (no completing blind from a pocket), and while the timer
// gates the task's Done; the button isn't drawn in those cases either.
export async function applyLockScreenDone(
  userId: string,
  tzOffsetMin: number,
  now: Date = new Date(),
): Promise<LockScreenState | null> {
  const { selectedTaskId: pointer, lentTaskId } = await getSelection(userId)
  const faceId = lentTaskId ?? pointer
  const face = faceId ? await loadTask(userId, faceId) : null
  if (face) {
    const timerTask = face.timekeeperId
      ? await loadTask(userId, face.timekeeperId)
      : face
    const running = timerTask?.timerStartedAt != null
    if (running && !isCompletionGated(face, now)) {
      // flow: the explicit Done of the Focus View. completeTask fires the
      // lock-screen sync itself, like every other entry point.
      await completeTask(userId, face.id, tzOffsetMin, true, false, true)
    }
  }
  return buildLockScreenState(userId)
}
