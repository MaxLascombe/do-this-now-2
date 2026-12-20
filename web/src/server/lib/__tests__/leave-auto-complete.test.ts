import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { dailyProgress, history, tasks, userState } from '@dtn/shared/schema'

import { db } from '../../../db'
import { completeTask, uncompleteTask, unselect } from '../actions'
import { applyLockScreenTimerAction } from '../lockscreen-timer'
import { getSelection } from '../selection'
import { applyTimerAction } from '../timer'

// Integration tests against a real Neon Postgres. Skipped in CI (no
// DATABASE_URL). Namespaced to a dedicated test user, cleaned up each run.

const TEST_USER = 'user_vitest_leave_autocomplete'
const STOP = { tzOffsetMin: 0 }
const PAST_GOAL = 31 * 60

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
      title: over.title ?? 'Leave test task',
      emoji: '✅',
      due: '2026-5-12',
      timeFrame: 30,
      timeframeType: 'fixed',
      ...over,
    })
    .returning()
  return row
}

// A fixed 30m task, selected and running, already past its target.
async function runningPastGoal(over: Partial<typeof tasks.$inferInsert> = {}) {
  const task = await makeTask({ timerAccumulatedSeconds: PAST_GOAL, ...over })
  await applyTimerAction(TEST_USER, task.id, { kind: 'start' }, STOP)
  return task
}

const historyFor = (taskId: string) =>
  db.select().from(history).where(eq(history.taskId, taskId))
const rowOf = async (id: string) =>
  (await db.select().from(tasks).where(eq(tasks.id, id)))[0]

describe.skipIf(!process.env.DATABASE_URL)(
  'leaving a past-goal fixed timer (integration)',
  () => {
    beforeEach(cleanup)
    afterAll(cleanup)

    it('Jump Back In to another task completes the one left, exactly once', async () => {
      const left = await runningPastGoal({ title: 'Left' })
      const next = await makeTask({ title: 'Next' })

      const result = await applyTimerAction(
        TEST_USER,
        next.id,
        { kind: 'start' },
        STOP,
      )

      expect(result.autoCompleted).toMatchObject({
        taskId: left.id,
        title: 'Left',
      })
      expect(await rowOf(left.id)).toBeUndefined()
      const rows = await db
        .select()
        .from(history)
        .where(eq(history.userId, TEST_USER))
      expect(rows).toHaveLength(1)
      expect(await getSelection(TEST_USER)).toMatchObject({
        selectedTaskId: next.id,
      })
      expect((await rowOf(next.id)).timerStartedAt).not.toBeNull()
    })

    it('a switch away from a repeating fixed task advances it and keeps it in Jump Back In', async () => {
      const left = await runningPastGoal({ title: 'Habit', repeat: 'Daily' })
      const next = await makeTask({ title: 'Next' })

      await applyTimerAction(TEST_USER, next.id, { kind: 'start' }, STOP)

      const row = await rowOf(left.id)
      expect(row.due).not.toBe('2026-5-12')
      expect(row.timerStartedAt).toBeNull()
      expect(await historyFor(left.id)).toHaveLength(1)
      const sel = await getSelection(TEST_USER)
      expect(sel.jumpBack.map((i) => i.id)).toContain(left.id)
    })

    it('Return completes it, and the result carries the undo handle', async () => {
      const left = await runningPastGoal({ repeat: 'Daily' })

      const result = await unselect(TEST_USER, STOP)

      expect(result.selectedTaskId).toBeNull()
      expect(result.autoCompleted?.taskId).toBe(left.id)
      expect(await historyFor(left.id)).toHaveLength(1)
    })

    it('Pause completes it and keeps a repeating task selected', async () => {
      const task = await runningPastGoal({ repeat: 'Daily' })

      const result = await applyTimerAction(
        TEST_USER,
        task.id,
        { kind: 'pause' },
        STOP,
      )

      expect(result.autoCompleted?.taskId).toBe(task.id)
      expect(result.timerStartedAt).toBeNull()
      expect(await historyFor(task.id)).toHaveLength(1)
      expect(await getSelection(TEST_USER)).toMatchObject({
        selectedTaskId: task.id,
      })
    })

    it('a re-pause of an already-paused task does not complete it again', async () => {
      const task = await runningPastGoal({ repeat: 'Daily', timeFrame: 30 })
      await applyTimerAction(TEST_USER, task.id, { kind: 'pause' }, STOP)
      await db
        .update(tasks)
        .set({ timerAccumulatedSeconds: PAST_GOAL })
        .where(eq(tasks.id, task.id))

      const again = await applyTimerAction(
        TEST_USER,
        task.id,
        { kind: 'pause' },
        STOP,
      )

      expect(again.autoCompleted).toBeUndefined()
      expect(await historyFor(task.id)).toHaveLength(1)
    })

    it('the lock screen pause takes the same path', async () => {
      const task = await runningPastGoal({ repeat: 'Daily' })
      await applyLockScreenTimerAction(TEST_USER, { action: 'pause' }, 0)
      expect(await historyFor(task.id)).toHaveLength(1)
    })

    it('leaving below the target only banks the time', async () => {
      const left = await makeTask({ timerAccumulatedSeconds: 10 * 60 })
      await applyTimerAction(TEST_USER, left.id, { kind: 'start' }, STOP)
      const next = await makeTask({ title: 'Next' })

      const result = await applyTimerAction(
        TEST_USER,
        next.id,
        { kind: 'start' },
        STOP,
      )

      expect(result.autoCompleted).toBeUndefined()
      expect(await historyFor(left.id)).toHaveLength(0)
      expect((await rowOf(left.id)).timerStartedAt).toBeNull()
    })

    it('leaving a paused past-goal task completes nothing', async () => {
      const left = await runningPastGoal({ repeat: 'Daily' })
      await applyTimerAction(
        TEST_USER,
        left.id,
        { kind: 'pause' },
        {
          ...STOP,
          autoComplete: false,
        },
      )
      const next = await makeTask({ title: 'Next' })

      await applyTimerAction(TEST_USER, next.id, { kind: 'start' }, STOP)
      await unselect(TEST_USER, STOP)

      expect(await historyFor(left.id)).toHaveLength(0)
    })

    it('switching to a sibling Child of the same running Keeper completes nothing', async () => {
      const keeper = await makeTask({
        title: 'Read',
        timerAccumulatedSeconds: PAST_GOAL,
      })
      const a = await makeTask({
        title: 'A',
        timeFrame: 0,
        timekeeperId: keeper.id,
      })
      const b = await makeTask({
        title: 'B',
        timeFrame: 0,
        timekeeperId: keeper.id,
      })
      await applyTimerAction(TEST_USER, a.id, { kind: 'start' }, STOP)

      const result = await applyTimerAction(
        TEST_USER,
        b.id,
        { kind: 'start' },
        STOP,
      )

      expect(result.autoCompleted).toBeUndefined()
      expect(await historyFor(keeper.id)).toHaveLength(0)
      expect((await rowOf(keeper.id)).timerStartedAt).not.toBeNull()
    })

    it('a client that has not opted in keeps the old behavior (no server completion)', async () => {
      const left = await runningPastGoal()
      await unselect(TEST_USER, { tzOffsetMin: 0, autoComplete: false })
      expect(await historyFor(left.id)).toHaveLength(0)
      expect((await rowOf(left.id)).timerStartedAt).toBeNull()
    })

    it('undo of a flowed Done does not complete the task it pauses', async () => {
      const done = await makeTask({ title: 'Done one', repeat: 'Daily' })
      await applyTimerAction(TEST_USER, done.id, { kind: 'start' }, STOP)
      const flowed = await makeTask({
        title: 'Flowed',
        timerAccumulatedSeconds: PAST_GOAL,
      })
      const { historyId } = await completeTask(TEST_USER, done.id, 0)
      await applyTimerAction(TEST_USER, flowed.id, { kind: 'start' }, STOP)

      await uncompleteTask(TEST_USER, historyId!, 0, true)

      expect(await historyFor(flowed.id)).toHaveLength(0)
      expect(await getSelection(TEST_USER)).toMatchObject({
        selectedTaskId: done.id,
      })
    })

    it('undoing an auto-complete restores the task', async () => {
      const left = await runningPastGoal({ repeat: 'Daily' })
      const { autoCompleted } = await unselect(TEST_USER, STOP)

      await uncompleteTask(TEST_USER, autoCompleted!.historyId, 0)

      const row = await rowOf(left.id)
      expect(row.due).toBe('2026-5-12')
      expect(await historyFor(left.id)).toHaveLength(0)
    })
  },
)
