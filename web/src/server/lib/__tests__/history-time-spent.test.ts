import { historyDayTotals } from '@dtn/shared/history-time'
import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { dailyProgress, history, tasks, userState } from '@dtn/shared/schema'

import { db } from '../../../db'
import { completeTask, getHistory } from '../actions'

// A completion records the time actually tracked, even past the planned time
// frame, and History's "Time spent" reads it back from the row (bug: it used
// the snapshot's timeFrame). Integration tests; skipped without DATABASE_URL.

const TEST_USER = 'user_vitest_history_time_spent'
const TRACKED = 10 * 3600 + 44 * 60 // 644 min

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
      title: 'Wrap gifts',
      emoji: '🎁',
      due: '2026-12-25',
      repeat: 'No Repeat',
      timeFrame: 300,
      timeframeType: 'fixed',
      timerAccumulatedSeconds: TRACKED,
      ...over,
    })
    .returning()
  return row
}

const historyFor = (taskId: string) =>
  db
    .select()
    .from(history)
    .where(eq(history.userId, TEST_USER))
    .then((rows) => rows.filter((r) => r.taskSnapshot.id === taskId))

describe.skipIf(!process.env.DATABASE_URL)(
  'History time spent is the tracked time (integration)',
  () => {
    beforeEach(cleanup)
    afterAll(cleanup)

    it('one-off fixed, no subtasks', async () => {
      const task = await makeTask()
      await completeTask(TEST_USER, task.id, 0)
      const rows = await historyFor(task.id)
      expect(rows).toHaveLength(1)
      expect(rows[0].actualSeconds).toBe(TRACKED)
      expect(historyDayTotals(rows)).toMatchObject({
        trackedMinutes: 644,
        countedMinutes: 644,
      })
    })

    it('one-off fluid with subtasks (last one finished)', async () => {
      const task = await makeTask({
        timeframeType: 'fluid',
        measurementCount: 1,
        subtasks: [
          { title: 'buy', done: true },
          { title: 'wrap', done: true },
        ],
      })
      await completeTask(TEST_USER, task.id, 0)
      const rows = await historyFor(task.id)
      expect(historyDayTotals(rows).trackedMinutes).toBe(644)
    })

    it('repeating fluid, no subtasks', async () => {
      const task = await makeTask({
        repeat: 'Daily',
        timeframeType: 'fluid',
        measurementCount: 3,
      })
      await completeTask(TEST_USER, task.id, 0)
      const rows = await historyFor(task.id)
      expect(historyDayTotals(rows).trackedMinutes).toBe(644)
    })

    it('repeating fluid with subtasks, read back through getHistory', async () => {
      const task = await makeTask({
        repeat: 'Daily',
        timeframeType: 'fluid',
        measurementCount: 3,
        subtasks: [{ title: 'a', done: true }],
      })
      await completeTask(TEST_USER, task.id, 0)
      const now = new Date()
      const day = `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}-${now.getUTCDate()}`
      const rows = (await getHistory(TEST_USER, day, 0)).filter(
        (r) => r.taskSnapshot.id === task.id,
      )
      expect(historyDayTotals(rows).trackedMinutes).toBe(644)
    })
  },
)
