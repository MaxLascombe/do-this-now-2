import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { dailyProgress, history, tasks, userState } from '@dtn/shared/schema'

import { db } from '../../../db'
import { applyLockScreenDone } from '../lockscreen-timer'
import { getSelection } from '../selection'
import { applyTimerAction } from '../timer'

// Integration tests against a real Neon Postgres. Skipped in CI (no
// DATABASE_URL). Namespaced to a dedicated test user, cleaned up each run.
//
// Lock Screen Done: the Focus View's Done from the lock screen — completes
// the face's task and flows to the next Top Task, refusing while paused or
// while the timer gates the task.

const TEST_USER = 'user_vitest_lockscreen_done'
const STOP = { tzOffsetMin: 0 }

async function cleanup() {
  await db.delete(history).where(eq(history.userId, TEST_USER))
  await db.delete(userState).where(eq(userState.userId, TEST_USER))
  await db.delete(tasks).where(eq(tasks.userId, TEST_USER))
  await db.delete(dailyProgress).where(eq(dailyProgress.userId, TEST_USER))
}

async function makeTask(over: Partial<typeof tasks.$inferInsert> = {}) {
  const [row] = await db
    .insert(tasks)
    .values({
      userId: TEST_USER,
      title: over.title ?? 'Lock screen task',
      emoji: '✅',
      due: '2026-5-12',
      timeFrame: 30,
      timeframeType: 'fluid',
      ...over,
    })
    .returning()
  return row
}

const historyCount = async () =>
  (await db.select().from(history).where(eq(history.userId, TEST_USER)))
    .length

describe.skipIf(!process.env.DATABASE_URL)(
  'Lock Screen Done (integration)',
  () => {
    beforeEach(cleanup)
    afterAll(cleanup)

    it('completes the running task and flows to the next, running', async () => {
      const first = await makeTask({ title: 'First' })
      const next = await makeTask({ title: 'Next', due: '2026-5-13' })
      await applyTimerAction(TEST_USER, first.id, { kind: 'start' }, STOP)

      const state = await applyLockScreenDone(TEST_USER, 0)

      expect(await historyCount()).toBe(1)
      expect((await getSelection(TEST_USER)).selectedTaskId).toBe(next.id)
      expect(state?.taskId).toBe(next.id)
      expect(state?.running).toBe(true)
      expect(state?.canDone).toBe(true)
    })

    it('with nothing to flow to, the face becomes Between Time', async () => {
      const only = await makeTask()
      await applyTimerAction(TEST_USER, only.id, { kind: 'start' }, STOP)

      const state = await applyLockScreenDone(TEST_USER, 0)

      expect(await historyCount()).toBe(1)
      expect((await getSelection(TEST_USER)).selectedTaskId).toBeNull()
      expect(state?.canDone).toBe(false)
      expect(state?.running).toBe(true)
    })

    it('does nothing while the timer is paused', async () => {
      const task = await makeTask()
      await applyTimerAction(TEST_USER, task.id, { kind: 'start' }, STOP)
      await applyTimerAction(TEST_USER, task.id, { kind: 'pause' }, STOP)

      const state = await applyLockScreenDone(TEST_USER, 0)

      expect(await historyCount()).toBe(0)
      expect(state?.taskId).toBe(task.id)
    })

    it('does nothing while a repeating fixed task is short of its target', async () => {
      const habit = await makeTask({
        timeframeType: 'fixed',
        repeat: 'Daily',
        timeFrame: 30,
      })
      await applyTimerAction(TEST_USER, habit.id, { kind: 'start' }, STOP)

      const state = await applyLockScreenDone(TEST_USER, 0)

      expect(await historyCount()).toBe(0)
      expect(state?.canDone).toBe(false)
    })
  },
)
