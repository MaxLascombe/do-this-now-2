import { and, eq } from 'drizzle-orm'

import { tasks } from '@dtn/shared/schema'
import { db } from '../../db'
import { buildLockScreenState } from './lockscreen'
import { getSelection } from './selection'
import { keepClock } from './clock'
import { applyBetweenAction, applyTimerAction } from './timer'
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
