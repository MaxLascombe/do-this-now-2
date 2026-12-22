import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { dailyProgress, history, tasks, userState } from '@dtn/shared/schema'

import { db } from '../../../db'
import { completeTask, uncompleteTask } from '../actions'
import { applyTimerAction } from '../timer'

// The history row is a snapshot of the task as it was when it was completed
// (CONTEXT.md: History) — never the rescheduled next occurrence. Integration
// tests against a real Postgres; skipped without DATABASE_URL.

const TEST_USER = 'user_vitest_history_snapshot'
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
      title: 'Snapshot task',
      emoji: '✅',
      due: '2026-5-12',
      repeat: 'Daily',
      timeFrame: 30,
      timeframeType: 'fluid',
      ...over,
    })
    .returning()
  return row
}

const historyFor = (taskId: string) =>
  db.select().from(history).where(eq(history.taskId, taskId))
const rowOf = async (id: string) =>
  (await db.select().from(tasks).where(eq(tasks.id, id)))[0]

describe.skipIf(!process.env.DATABASE_URL)(
  'history row snapshots the task at completion (integration)',
  () => {
    beforeEach(cleanup)
    afterAll(cleanup)

    it('fluid repeating: old due, estimate, snooze count and timer, not the next occurrence', async () => {
      const task = await makeTask({
        due: '2026-5-12',
        dueTime: '09:00',
        strictDeadline: true,
        canDoEarly: false,
        timeFrame: 30,
        measurementCount: 3,
        snoozeCount: 4,
        timerAccumulatedSeconds: 600,
        subtasks: [{ title: 'a', done: true }],
        tags: ['home'],
      })

      await completeTask(TEST_USER, task.id, 0)

      const next = await rowOf(task.id)
      expect(next.due).toBe('2026-5-13')
      expect(next.snoozeCount).toBe(0)
      expect(next.timerAccumulatedSeconds).toBe(0)
      expect(next.timeFrame).not.toBe(30)

      const [row] = await historyFor(task.id)
      expect(row.actualSeconds).toBe(600)
      expect(row.taskSnapshot).toMatchObject({
        id: task.id,
        title: 'Snapshot task',
        due: '2026-5-12',
        dueTime: '09:00',
        strictDeadline: true,
        canDoEarly: false,
        timeFrame: 30,
        timeframeType: 'fluid',
        measurementCount: 3,
        snoozeCount: 4,
        timerAccumulatedSeconds: 600,
        tags: ['home'],
        subtasks: [{ title: 'a', done: true }],
      })
    })

    it('rolling: the snapshot keeps the overdue due date', async () => {
      const task = await makeTask({
        due: '2026-1-5',
        repeat: 'Weekly',
        rolling: true,
      })
      await completeTask(TEST_USER, task.id, 0)
      expect((await rowOf(task.id)).due).not.toBe('2026-1-5')
      const [row] = await historyFor(task.id)
      expect(row.taskSnapshot.due).toBe('2026-1-5')
      expect(row.taskSnapshot.rolling).toBe(true)
    })

    it('fixed repeating with catch-up: every row carries the pre-completion due', async () => {
      const task = await makeTask({
        timeframeType: 'fixed',
        timeFrame: 10,
        timerAccumulatedSeconds: 25 * 60,
      })
      await completeTask(TEST_USER, task.id, 0)
      expect((await rowOf(task.id)).due).toBe('2026-5-14')
      expect((await rowOf(task.id)).timerAccumulatedSeconds).toBe(5 * 60)
      const rows = await historyFor(task.id)
      expect(rows).toHaveLength(2)
      for (const row of rows) {
        expect(row.taskSnapshot.due).toBe('2026-5-12')
        expect(row.taskSnapshot.timerAccumulatedSeconds).toBe(25 * 60)
        expect(row.actualSeconds).toBe(10 * 60)
      }
    })

    it('auto-complete of a past-goal fixed timer snapshots the old due', async () => {
      const task = await makeTask({
        timeframeType: 'fixed',
        timeFrame: 30,
        timerAccumulatedSeconds: 31 * 60,
      })
      await applyTimerAction(TEST_USER, task.id, { kind: 'start' }, STOP)
      const result = await applyTimerAction(
        TEST_USER,
        task.id,
        { kind: 'pause' },
        STOP,
      )
      expect(result.autoCompleted?.taskId).toBe(task.id)
      expect((await rowOf(task.id)).due).toBe('2026-5-13')
      const [row] = await historyFor(task.id)
      expect(row.taskSnapshot.due).toBe('2026-5-12')
      expect(row.actualSeconds).toBe(30 * 60)
    })

    it('completing the last subtask snapshots the old due', async () => {
      const task = await makeTask({
        subtasks: [
          { title: 'a', done: true },
          { title: 'b', done: false },
        ],
      })
      await completeTask(TEST_USER, task.id, 0)
      expect((await rowOf(task.id)).due).toBe('2026-5-13')
      const [row] = await historyFor(task.id)
      expect(row.taskSnapshot.due).toBe('2026-5-12')
    })

    it('undo restores the pre-completion due from the snapshot', async () => {
      const task = await makeTask({ due: '2026-5-12' })
      const { historyId } = await completeTask(TEST_USER, task.id, 0)
      const restored = await uncompleteTask(TEST_USER, historyId!, 0)
      expect(restored.due).toBe('2026-5-12')
    })
  },
)
